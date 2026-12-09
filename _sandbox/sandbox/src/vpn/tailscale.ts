import { access, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { pollUntil } from "@intentic/base/async";
import { errnoCode, errorMessage, stdoutOf, undefinedIfMissing } from "@intentic/base/errors";
import { forkedExec } from "@intentic/base/git";
import { parseJsonWith } from "@intentic/base/json";
import type { IntenticLine } from "@intentic/sandbox-contract/events/system-events";
import type { TailscaleVpnConfig, VpnConfig } from "@intentic/sandbox-contract/schemas/vpn";
import { z } from "zod";
import { opt } from "../opt.js";
import { spawnAs } from "../workload/workload-class.js";
import { activeResolvers, halt, interfaceAddress, interfaceRoutes, livePid, logTail, processAlive, toolMissing } from "../tunnel/net-probe.js";
import { SignInNeeded, type VpnDialOptions, type VpnDriver, type VpnProbe } from "./vpn-driver.js";
import { failedNotePath, interfaceName, logPath, pidPath, tailscaleStateDir, vpnDir } from "./vpn-paths.js";

/* TAILSCALE: the sandbox joins a tailnet as a machine of its own, with tailscaled on the vpn capability's tun device.

- tailscaled runs only while the tunnel is up or being dialled: a dial that fails or is abandoned stops it, and so does
  a disconnect. Its state (the node's keys, so the sign-in) is on the history volume (vpn-paths.ts), so a rebuild keeps
  the sandbox signed in and the next dial is seconds.
- It listens on the socket the bare `tailscale` CLI looks for, so the agent's `tailscale status`, `tailscale ping` and
  `tailscale ip` work as anywhere. One tailnet at a time follows: two tailscaleds in one network namespace would fight
  over routing table 52 and the rules that point at it.
- Signing in is `tailscale up`'s own: with an auth key, written to a file for the dial so it never shows in `ps`; without
  one, `up` prints a link, which the dial streams to whoever pressed Connect and then waits on.
- Firewall rules are tailscaled's to skip (`--netfilter-mode=off`): the container's iptables belong to its Docker
  engine, and shields-up is enforced by tailscaled's own packet filter, not by iptables. */

// The drivers table hands each driver its own provider's connections; narrowed rather than cast, so a mix-up says so.
const config = (raw: VpnConfig): TailscaleVpnConfig => {
    if (raw.provider !== "tailscale") {
        throw new Error(`the tailscale driver was handed a ${raw.provider} connection`);
    }
    return raw;
};

// Where the bare `tailscale` CLI looks for its daemon.
export const TAILSCALE_SOCKET = "/var/run/tailscale/tailscaled.sock";
// tailscaled's own routing table on Linux: the tailnet's routes live there, not in main.
const TAILSCALE_TABLE = "52";
const START_TIMEOUT_MS = 15_000;
const STOP_TIMEOUT_MS = 10_000;
// A dial with an auth key, or by a sandbox already signed in, is up in seconds; past this something is wedged.
const DIAL_TIMEOUT_MS = 90_000;
// A link waits on a person: to open it and sign in, or an admin to approve the machine.
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const SIGN_IN_MINUTES = SIGN_IN_TIMEOUT_MS / 60_000;

// What it dials, for display: Tailscale's own coordination server, or the login server set, as host[:port].
export const tailscaleGateway = (raw: TailscaleVpnConfig): string => {
    if (raw.loginServer === undefined) {
        return "login.tailscale.com";
    }
    const url = new URL(raw.loginServer);
    // Spelled where it is not https's, so the egress fence's suggestion (hosts/egress/suggestions.ts) gets the right one.
    const port = url.port === "" && url.protocol === "http:" ? "80" : url.port;
    return port === "" ? url.hostname : `${url.hostname}:${port}`;
};

// The machine's name on the tailnet: the one set, else `intentic-<id>` made a DNS label.
export const tailnetName = (id: string, raw: TailscaleVpnConfig): string =>
    raw.hostname ??
    `intentic-${id}`
        .toLowerCase()
        .replaceAll(/[^a-z0-9-]/gu, "-")
        .slice(0, 63)
        .replace(/-+$/u, "");

export const tailscaledArgs = (id: string): string[] => [
    `--state=${join(tailscaleStateDir(id), "tailscaled.state")}`,
    `--statedir=${tailscaleStateDir(id)}`,
    `--socket=${TAILSCALE_SOCKET}`,
    `--tun=${interfaceName(id)}`,
];

// `up --reset`: the capability is the whole intent, so a setting left out goes back to Tailscale's default rather than
// `up` refusing because an earlier dial set it.
export const upArgs = (id: string, raw: TailscaleVpnConfig, authKeyFile: string | undefined): string[] => [
    `--socket=${TAILSCALE_SOCKET}`,
    "up",
    "--reset",
    `--hostname=${tailnetName(id, raw)}`,
    `--accept-routes=${raw.acceptRoutes === "on"}`,
    `--accept-dns=${raw.acceptDns === "on"}`,
    `--shields-up=${raw.allowIncoming !== "on"}`,
    "--netfilter-mode=off",
    ...(raw.loginServer === undefined ? [] : [`--login-server=${raw.loginServer}`]),
    // LAN access kept: the sandbox's own networks (Docker's bridge, its DNS) stay direct under an exit node.
    ...(raw.exitNode === undefined ? [] : [`--exit-node=${raw.exitNode}`, "--exit-node-allow-lan-access"]),
    ...(raw.tags === undefined
        ? []
        : [
              `--advertise-tags=${raw.tags
                  .split(",")
                  .map((tag) => tag.trim())
                  .join(",")}`,
          ]),
    ...(authKeyFile === undefined ? [] : [`--auth-key=file:${authKeyFile}`]),
];

// What one line of `tailscale up` says to a person: a link to open (the line before it asked them to visit one), or
// text worth passing on. Blank lines say nothing; the netfilter line is about the flag this driver sets on purpose.
export type UpLine = { readonly kind: "link"; readonly url: string; readonly message: string } | { readonly kind: "text"; readonly message: string };

export const upLineReader = (): ((line: string) => UpLine | undefined) => {
    let asked: string | undefined;
    return (raw) => {
        const line = raw.trim();
        if (line === "") {
            return undefined;
        }
        const url = /^https?:\/\/\S+$/u.exec(line)?.[0];
        if (url !== undefined && asked !== undefined) {
            const said = `${asked.replace(/[\s:]+$/u, "")}: ${url}`;
            asked = undefined;
            return { kind: "link", url, message: said };
        }
        if (/\bvisit\b/iu.test(line) && line.endsWith(":")) {
            asked = line;
            return undefined;
        }
        asked = undefined;
        return /netfilter/iu.test(line) ? undefined : { kind: "text", message: line };
    };
};

// The sentence for a failed dial, read off `up`'s output or tailscaled's log; undefined when nothing is recognised.
export const tailscaleFailureHint = (output: string): string | undefined => {
    // The control server says "invalid key: …" of an auth key it will not take, whatever the reason.
    if (/\b(?:auth ?key|api key|invalid key)\b/iu.test(output) && /invalid|expired|not valid|unauthori[sz]ed|revoked|not found|does not exist/iu.test(output)) {
        return "The tailnet refused the auth key: it has expired, was revoked, or was a single-use key already spent. Make a new one in the admin console and set it on this connection.";
    }
    if (/tags?\b.*(?:invalid|not permitted|not allowed)|(?:invalid|not permitted|not allowed).*\btags?\b/iu.test(output)) {
        return "The tailnet would not give this sandbox the tags it asked for: whoever signs in, or the auth key, has to own each one (tagOwners in the tailnet policy).";
    }
    if (/exit[- ]node/iu.test(output)) {
        return "No tailnet machine by that name or address offers itself as an exit node. Check the name, and that the machine advertises it.";
    }
    if (/CreateTUN|\/dev\/net\/tun|operation not permitted/iu.test(output)) {
        return "tailscaled could not create its network interface. The VPN capability's rebuild brings the tun device and the privilege to configure it: rebuild from Sandbox ▸ Environment.";
    }
    return undefined;
};

// The parts of `tailscale status --json` (ipnstate.Status) read here; Go writes an empty slice or struct as null.
const TailscaleStatusSchema = z.object({
    BackendState: z.string().optional(),
    AuthURL: z.string().optional(),
    TailscaleIPs: z.array(z.string()).nullish(),
    Self: z.object({ DNSName: z.string().optional() }).nullish(),
});
export type TailscaleStatus = z.infer<typeof TailscaleStatusSchema>;

export interface TailscaleLive {
    readonly address?: string | undefined;
    readonly routes: readonly string[];
    readonly dns: readonly string[];
}

// The live link from tailscaled's own state, with what the OS says about its interface once it runs.
export const tailscaleProbe = (status: TailscaleStatus | undefined, iface: string, live?: TailscaleLive): VpnProbe => {
    switch (status?.BackendState) {
        case "Running": {
            const dnsName = status.Self?.DNSName?.replace(/\.$/u, "") ?? "";
            return {
                state: "connected",
                interface: iface,
                address: live?.address ?? status.TailscaleIPs?.find((ip) => ip.includes(".")),
                routes: live?.routes ?? [],
                dns: live?.dns ?? [],
                ...opt("detail", dnsName === "" ? undefined : `On the tailnet as ${dnsName}.`),
            };
        }
        case "NeedsLogin":
            // With a link it is a dial waiting on its person; without one, the tailnet signed this machine out under it.
            return status.AuthURL !== undefined && status.AuthURL !== ""
                ? { state: "connecting", detail: `Waiting for the sign-in at ${status.AuthURL}` }
                : {
                      state: "failed",
                      detail: "The tailnet signed this sandbox out (its key expired or the machine was removed). Press Connect and sign in again.",
                  };
        case "NeedsMachineAuth":
            return { state: "connecting", detail: "Waiting for a tailnet admin to approve this machine." };
        case "Stopped":
            return { state: "disconnected" };
        default:
            // Not answering yet, NoState or Starting: on its way.
            return { state: "connecting", interface: iface };
    }
};

const tailscale = (args: readonly string[], timeoutMs: number) => forkedExec("tailscale", [`--socket=${TAILSCALE_SOCKET}`, ...args], { timeout: timeoutMs });

// tailscaled's own view, or undefined while nothing answers on the socket. `status --json` can exit non-zero with the
// JSON still printed (logged out), so the output is read whatever the exit.
const statusOf = async (): Promise<TailscaleStatus | undefined> => {
    const stdout = await tailscale(["status", "--json", "--peers=false"], 5_000).then(({ stdout: printed }) => printed, stdoutOf);
    return parseJsonWith(stdout ?? "", TailscaleStatusSchema);
};

const ownPid = (id: string): Promise<number | undefined> => livePid(pidPath(id), "tailscaled");

// Another connection's tailscaled still running, by the interface it holds.
const otherTailnet = async (id: string): Promise<string | undefined> => {
    const own = `${interfaceName(id)}.pid`;
    const names = ((await readdir(vpnDir()).catch(undefinedIfMissing)) ?? []).filter((name) => name.endsWith(".pid") && name !== own);
    const live = await Promise.all(names.map(async (name) => ((await livePid(join(vpnDir(), name), "tailscaled")) === undefined ? undefined : name)));
    return live.find((name) => name !== undefined)?.slice(0, -".pid".length);
};

const startDaemon = async (id: string): Promise<void> => {
    await mkdir(vpnDir(), { recursive: true, mode: 0o700 });
    await mkdir(tailscaleStateDir(id), { recursive: true, mode: 0o700 });
    await mkdir(dirname(TAILSCALE_SOCKET), { recursive: true, mode: 0o755 });
    let exited = false;
    const log = await open(logPath(id), "w", 0o600);
    try {
        // Its own process group, as openconnect's: netd ends the daemon's group with a crashed daemon, and the boot sweep
        // adopts a tailscaled (generation-sweep.ts) so a tunnel outlives a daemon restart.
        const child = spawnAs({ class: "service" }, "tailscaled", tailscaledArgs(id), { stdio: ["ignore", log.fd, log.fd], detached: true });
        await new Promise<void>((resolve, reject) => {
            child.once("spawn", resolve);
            child.once("error", reject);
        });
        child.once("exit", () => {
            exited = true;
        });
        child.unref();
        await writeFile(pidPath(id), `${child.pid}\n`, { mode: 0o600 });
    } finally {
        await log.close();
    }
    // Bounded, and only while a dial waits on it: nothing announces the socket answering.
    const ready = await pollUntil(async () => exited || (await statusOf()) !== undefined, { intervalMs: 200, timeoutMs: START_TIMEOUT_MS });
    if (exited || !ready) {
        const tail = await logTail(logPath(id));
        throw new Error(
            [`tailscaled ${exited ? "stopped as it started" : `did not answer within ${START_TIMEOUT_MS / 1000}s`}.`, tailscaleFailureHint(tail), tail]
                .filter((part) => part !== undefined && part !== "")
                .join("\n"),
        );
    }
};

// `down` first, so tailscaled takes its routes and DNS back out while it is sure of them; then gone before returning,
// since a dial right after (every re-apply) would otherwise start a second tailscaled on the socket and tun the first
// is still letting go of.
const stopDaemon = async (id: string): Promise<void> => {
    const pid = await ownPid(id);
    if (pid === undefined) {
        await rm(pidPath(id), { force: true });
        return;
    }
    await tailscale(["down"], 10_000)
        // allow(silent-catch): best-effort; the TERM below has tailscaled take its routes and DNS out all the same.
        .catch(() => undefined);
    await halt(pidPath(id), "tailscaled");
    // allow(product-polling): a tailscaled this daemon may have adopted, not started, exiting has no event in Node (no pidfd); bounded.
    const gone = await pollUntil(async () => !(await processAlive(pid, "tailscaled")), { intervalMs: 100, timeoutMs: STOP_TIMEOUT_MS });
    if (!gone) {
        try {
            process.kill(pid, "SIGKILL");
        } catch (error) {
            if (errnoCode(error) !== "ESRCH") {
                throw error;
            }
        }
    }
};

// `tailscale up`, its output streamed: a link becomes a progress line and buys the person time, or ends an unattended
// dial; anything else said is passed on. Its own exit is the verdict, as openconnect's is.
async function* runUp(args: readonly string[], unattended: boolean): AsyncGenerator<IntenticLine> {
    const child = spawnAs({ class: "command" }, "tailscale", args, { stdio: ["ignore", "pipe", "pipe"] });
    const exited = new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve(signal === null ? (code ?? 1) : 124));
    });
    // allow(silent-catch): awaited below once the output ends, which throws the same rejection; this only keeps a spawn failure from being unhandled meanwhile.
    exited.catch(() => undefined);
    const output = new PassThrough();
    let streams = 2;
    const ended = (): void => {
        streams -= 1;
        if (streams === 0) {
            output.end();
        }
    };
    for (const stream of [child.stdout, child.stderr]) {
        stream.once("end", ended);
        stream.pipe(output, { end: false });
    }
    let waitedOn: string | undefined;
    let timedOut = false;
    const kill = (): void => {
        timedOut = true;
        child.kill("SIGTERM");
    };
    let deadline = setTimeout(kill, DIAL_TIMEOUT_MS);
    const recent: string[] = [];
    const read = upLineReader();
    try {
        for await (const line of createInterface({ input: output, crlfDelay: Number.POSITIVE_INFINITY })) {
            if (line.trim() !== "") {
                recent.push(line.trim());
                recent.splice(0, Math.max(0, recent.length - 12));
            }
            const said = read(line);
            if (said?.kind === "link") {
                if (unattended) {
                    throw new SignInNeeded(said.message);
                }
                waitedOn = said.url;
                clearTimeout(deadline);
                deadline = setTimeout(kill, SIGN_IN_TIMEOUT_MS);
                yield { kind: "log", message: `${said.message} (connects as soon as that is done; waiting up to ${SIGN_IN_MINUTES} minutes)` };
            } else if (said !== undefined) {
                yield { kind: "log", message: said.message };
            }
        }
        const code = await exited;
        if (code !== 0) {
            const told = recent.join("\n");
            const why = timedOut
                ? waitedOn === undefined
                    ? `tailscale up did not finish within ${DIAL_TIMEOUT_MS / 1000}s.`
                    : `Nobody finished at ${waitedOn} within ${SIGN_IN_MINUTES} minutes. Press Connect again for a fresh link.`
                : `tailscale up failed (exit ${code}).`;
            throw new Error([why, tailscaleFailureHint(told), told].filter((part) => part !== undefined && part !== "").join("\n"));
        }
    } finally {
        clearTimeout(deadline);
        if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGTERM");
        }
    }
}

const authKeyPath = (id: string): string => join(tailscaleStateDir(id), "auth-key");
const statePath = (id: string): string => join(tailscaleStateDir(id), "tailscaled.state");
const exists = (path: string): Promise<boolean> => access(path).then(
    () => true,
    () => false,
);

const signIn = async function* (id: string, raw: TailscaleVpnConfig, options: VpnDialOptions): AsyncGenerator<IntenticLine> {
    const keyFile = raw.authKey === undefined ? undefined : authKeyPath(id);
    if (keyFile !== undefined && raw.authKey !== undefined) {
        await writeFile(keyFile, raw.authKey, { mode: 0o600 });
    }
    try {
        yield { kind: "log", message: `Joining the tailnet at ${tailscaleGateway(raw)} as ${tailnetName(id, raw)}…` };
        yield* runUp(upArgs(id, raw, keyFile), options.unattended === true);
    } finally {
        if (keyFile !== undefined) {
            await rm(keyFile, { force: true });
        }
    }
};

const notSignedIn = (id: string): SignInNeeded =>
    new SignInNeeded(`${id} is not signed in to the tailnet yet. Press Connect on its row and open the link it shows, or set an auth key on it.`);

export const tailscaleDriver: VpnDriver = {
    gateway: (raw) => tailscaleGateway(config(raw)),
    write: async (id) => {
        await mkdir(vpnDir(), { recursive: true, mode: 0o700 });
        await mkdir(tailscaleStateDir(id), { recursive: true, mode: 0o700 });
    },
    // Signed out on the way out, so the machine leaves the tailnet rather than lingering there offline with a live key.
    // That needs the daemon, which is down by now: started for the sign-out alone, best-effort, then its state goes.
    erase: async (id) => {
        if ((await exists(statePath(id))) && !(await toolMissing("tailscale", ["version"]))) {
            try {
                await startDaemon(id);
                await tailscale(["logout"], 15_000);
            } catch {
                // allow(silent-catch): the state is removed below either way; an unreachable tailnet only leaves the machine listed there.
            } finally {
                await stopDaemon(id);
            }
        }
        await rm(tailscaleStateDir(id), { recursive: true, force: true });
        await Promise.all([pidPath(id), logPath(id), failedNotePath(id)].map((path) => rm(path, { force: true })));
    },
    // A rename keeps the sign-in: the state moves to the new name instead of being signed out with the old one.
    move: async (from, to) => {
        if (await exists(tailscaleStateDir(from))) {
            await rm(tailscaleStateDir(to), { recursive: true, force: true });
            await rename(tailscaleStateDir(from), tailscaleStateDir(to));
        }
        await Promise.all([pidPath(from), logPath(from), failedNotePath(from)].map((path) => rm(path, { force: true })));
    },
    missingTool: async () => ((await toolMissing("tailscale", ["version"])) ? "tailscale" : undefined),
    async *connect(id, raw, options) {
        const tailnet = config(raw);
        const other = await otherTailnet(id);
        if (other !== undefined) {
            throw new Error(`Another Tailscale connection is up (on ${other}). A sandbox joins one tailnet at a time: disconnect that one first.`);
        }
        const running = (await ownPid(id)) !== undefined;
        if (running && (await statusOf())?.BackendState === "Running") {
            yield { kind: "log", message: `${id} is already on the tailnet.` };
            return;
        }
        if (!running && (await statusOf()) !== undefined) {
            throw new Error(`A tailscaled this connection did not start already answers on ${TAILSCALE_SOCKET}. Stop it first (tailscale down, then end the process).`);
        }
        // Never signed in and no key: an unattended dial would only stop at the link, so it does not start the daemon.
        if (options.unattended === true && tailnet.authKey === undefined && !(await exists(statePath(id)))) {
            throw notSignedIn(id);
        }
        await rm(failedNotePath(id), { force: true });
        let up = false;
        try {
            if (!running) {
                yield { kind: "log", message: "Starting tailscaled…" };
                await startDaemon(id);
            }
            yield* signIn(id, tailnet, options);
            up = true;
        } catch (error) {
            if (error instanceof SignInNeeded) {
                throw notSignedIn(id);
            }
            const message = errorMessage(error);
            await writeFile(failedNotePath(id), tailscaleFailureHint(message) ?? message.split("\n")[0] ?? message, { mode: 0o600 });
            throw error;
        } finally {
            // A dial that failed, waited out or was abandoned leaves no tailscaled behind: it runs only while up.
            if (!up) {
                await stopDaemon(id);
            }
        }
        const live = await tailscaleDriver.probe(id, raw);
        yield {
            kind: "log",
            message: `Connected ${id}. ${live.detail ?? "It is on the tailnet."} \`tailscale status\` lists the tailnet's machines.`,
        };
    },
    disconnect: async (id) => {
        await stopDaemon(id);
        await rm(failedNotePath(id), { force: true });
    },
    probe: async (id): Promise<VpnProbe> => {
        const name = interfaceName(id);
        if ((await ownPid(id)) === undefined) {
            if (await toolMissing("tailscale", ["version"])) {
                return { state: "unavailable" };
            }
            const note = (await readFile(failedNotePath(id), "utf8").catch(undefinedIfMissing))?.trim();
            return note === undefined || note === "" ? { state: "disconnected" } : { state: "failed", detail: note };
        }
        const status = await statusOf();
        if (status?.BackendState !== "Running") {
            return tailscaleProbe(status, name);
        }
        const [address, routes, dns] = await Promise.all([interfaceAddress(name), interfaceRoutes(name, TAILSCALE_TABLE), activeResolvers()]);
        return tailscaleProbe(status, name, { address, routes, dns });
    },
};
