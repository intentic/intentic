import { sha256Hex } from "@intentic/sandbox-contract/ids/tunnel-ids";
import type { Config } from "../env.config.js";
import { isContainerPort, isDevToolsPort } from "./port-identity.js";
import type { Seen } from "./port-forwards.js";
import { preferredListeners, type ListeningPort } from "./port-scan.js";

/* Whether a port may be given an address on the outside, read off a fresh scan: the same reasons for this sandbox's own
   forward (ports.routes.ts) and for a runner's port the parent asks this runner about (runners/live, 2026-11-23). */

// The daemon's own listeners, never listed or forwarded: netd's daemon port, its preview port and its loopback listener
// (bootstrap/netd-door.ts listenConfigOf), and sshd. The loopback one binds every interface in a container and answers the
// daemon's whole API, which on a runner (no auth) a preview of it would hand to anyone with the address (2026-11-23).
export const daemonListenerPorts = (config: { readonly [K in "sandbox" | "preview" | "local"]: Pick<Config[K], "port"> }): ReadonlySet<number> =>
    new Set([config.sandbox.port, config.preview.port, config.local.port, 22]);

export interface PortVerdict {
    readonly refused?: string | undefined;
    // Nothing listens there now, which refuses a new forward and leaves one made before to its server's next run.
    readonly absent?: boolean | undefined;
    readonly socket?: string | undefined;
    readonly marks?: string[] | undefined;
}

type Endpoint =
    | { readonly refused: string; readonly absent?: true; readonly socket?: never }
    | { readonly refused?: never; readonly absent?: never; readonly socket: string; readonly marks: string[]; readonly host: ListeningPort["host"] };

// A listener's command line in its folder. Docker runs a proxy per address family, alike but for the address each binds.
const commandMark = ({ command, cwd }: Pick<ListeningPort, "command" | "cwd">): string | undefined =>
    command === undefined || cwd === undefined ? undefined : sha256Hex(`${cwd}\0${command.replace(/ -host-ip \S+/, "")}`);

/** What a listener's server is known by from one run of it to the next: its command line in its folder, or its terminal in
 * that folder, since a server may retitle itself once it is up (Next.js) or come back with another flag. Every container's
 * proxy runs in the engine's one terminal, which says nothing of whose it is. Digests, since a runner's are compared on
 * the parent and a command line can hold a password. */
export const marksOf = (listener: Pick<ListeningPort, "command" | "cwd" | "session">): string[] => {
    const { cwd, session } = listener;
    const terminal = cwd === undefined || session === undefined || isContainerPort(listener) ? undefined : sha256Hex(`${cwd}\0${session}`);
    return [commandMark(listener), terminal].filter((mark) => mark !== undefined);
};

// Whether whichever of these a dial lands on is the same server: one process's sockets, or one program's (SO_REUSEPORT
// workers, Docker's two proxies).
const oneServer = (rows: readonly ListeningPort[]): boolean =>
    rows.length === 1 || [(row: ListeningPort) => row.pid, commandMark].some((of) => of(rows[0]!) !== undefined && rows.every((row) => of(row) === of(rows[0]!)));

// The proxy dials one family explicitly. A runner dials localhost, so both families must agree.
export const vetEndpoint = (
    port: number,
    listeners: readonly ListeningPort[],
    reserved: ReadonlySet<number>,
    tunnels: ReadonlySet<number>,
    dial: "local" | "runner" = "local",
): Endpoint => {
    if (tunnels.has(port)) {
        return { refused: "A tunnel to a device cannot be forwarded" };
    }
    if (reserved.has(port)) {
        return { refused: `port ${port} belongs to the sandbox itself and can't be forwarded` };
    }
    const candidates = listeners.filter((row) => row.port === port);
    const [selected] = preferredListeners(candidates);
    if (!selected) {
        return { refused: `nothing is listening on port ${port}`, absent: true };
    }
    if (!selected.forwardable) {
        return { refused: `port ${port} is bound to a loopback address the preview proxy can't reach` };
    }
    const reachable = candidates.filter((row) => row.forwardable && (dial === "runner" || row.host === selected.host));
    if (reachable.some(isDevToolsPort)) {
        return { refused: `port ${port} drives a browser through DevTools and exposes signed-in sessions. It cannot be forwarded.` };
    }
    if (!oneServer(reachable)) {
        return { refused: "Conflicting listeners share this port." };
    }
    if (reachable.some((row) => !row.socket)) {
        return { refused: "The listening socket could not be identified." };
    }
    // A localhost dial can land on either family, so the identity is every socket's.
    return { socket: reachable.map((row) => row.socket).sort().join(","), marks: marksOf(selected), host: selected.host };
};

/** What a verdict says of a forward made before; none is a runner that is away, whose port nobody can see. */
export const seenOf = (verdict: (PortVerdict & { readonly host?: ListeningPort["host"] }) | undefined): Seen => {
    if (verdict === undefined || verdict.absent) {
        return "absent";
    }
    return verdict.socket === undefined ? "refused" : { socket: verdict.socket, marks: verdict.marks, host: verdict.host ?? "127.0.0.1" };
};

// Automatic routes may only use an endpoint one server answers. Manual forwarding reports a reason instead, so the owner
// can see which listener needs attention.
export const unambiguousListeners = (listeners: readonly ListeningPort[]): ListeningPort[] => {
    const groups = Map.groupBy(
        listeners.filter((row) => row.forwardable),
        (row) => `${row.host}:${row.port}`,
    );
    return [...groups.values()].flatMap((rows) => (oneServer(rows) && !rows.some(isDevToolsPort) ? rows : []));
};
