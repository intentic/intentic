import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { pidFileBody } from "@intentic/local-agent";
import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import { localDaemonPort } from "@intentic/sandbox-run";
import { unstubbed } from "@intentic/testing";
import { SETTLES, stubGlobal, waitFor } from "@intentic/testing/bun";
import type { MirroredPort, Pairing, SkippedPort } from "../config.js";
import type { ForwardExecutor, LocalHolds } from "../mirror.js";

// config.ts reads homedir() at import time; HOME must point at a throwaway dir before the dynamic import below,
// or machine.pid lands in the real ~/.intentic/machine.
process.env["HOME"] = mkdtempSync(join(tmpdir(), "machine-mirror-"));
process.env["USERPROFILE"] = process.env["HOME"];
const { runPidPath } = await import("../../config.js");
const { BUSY_GRACE_MS, busyLastPass, fetchWorkspaceListing, handOver, markPrepared, mirrorable, mirrorsByDefault, othersHolding, pollDue, reconcileForwards, recordedForwards, retireMirroredPort, retirePairingMirror, skippedPortsOf, reportCarriers, strandedForwards, SyncAuthError, unpreparedSetups } = await import("../mirror.js");
const { SandboxGoneError } = await import("../gone.js");
const { mirrorHeartbeatPath, readState, upsertPairing } = await import("../config.js");
const { createHeartbeat, stopHeartbeat } = await import("../heartbeat.js");
const { readResidentPid, runForeground } = await import("../../resident/resident.js");
const { stopResident } = await import("../../resident/supervision.js");
const { forwardSessionName, mutagenForwardArgs } = await import("../mutagen.js");
// setup() creates ~/.intentic/machine on write; the pidfile test writes there directly, so make it first.
await mkdir(dirname(runPidPath), { recursive: true });

describe("failing-pairing backoff", () => {
    // Measured in time, not polls: the ladder below stretches the gaps, so a poll count would put the hour hours away.
    it("owes a healthy pairing, or one failing for under a minute, a poll every tick, and a long-dead one one every five minutes", () => {
        const now = 10_000_000;
        expect(pollDue(undefined, now)).toBe(true);
        expect(pollDue({ since: now - 59_999, lastTried: now - 1 }, now)).toBe(true);
        // Failing for two minutes: on the 30s rung, and a tick 5s after the last try is not due.
        expect(pollDue({ since: now - 120_000, lastTried: now - 5_000 }, now)).toBe(false);
        expect(pollDue({ since: now - 120_000, lastTried: now - 31_000 }, now)).toBe(true);
        // Failing for a day: still probed, but not 240 times an hour.
        expect(pollDue({ since: now - 86_400_000, lastTried: now - 5 * 59_000 }, now)).toBe(false);
        expect(pollDue({ since: now - 86_400_000, lastTried: now - 5 * 60_001 }, now)).toBe(true);
    });
});

// THE WATCHER IS THE ONLY THING THAT CREATES SESSIONS, so it has to notice every setup, including one made while it
// runs. `setup` used to create the session itself while the agent it had just started prepared the same pairing, and
// a user's PC ended up with two identical sessions for every folder.
describe("unpreparedSetups", () => {
    const pairing = { sandboxUrl: "https://s.example.dev", sandboxId: "sandbox-a", mode: "sync", localDir: "/home/u/a", syncToken: "t1" } as const;

    it("prepares a pairing the watcher has not seen, and never the same setup twice", () => {
        const prepared = new Set<string>();
        expect(unpreparedSetups([pairing], prepared)).toEqual([pairing]);
        markPrepared(prepared, pairing);
        expect(unpreparedSetups([pairing], prepared)).toEqual([]);
        // Re-read every tick with its ports and switches rewritten: still the same setup.
        expect(unpreparedSetups([{ ...pairing, mirrorOff: true, mirroredPorts: [{ port: 5173, host: "127.0.0.1" }] }], prepared)).toEqual([]);
    });

    // Every `setup` mints a new token, so running it again (a takeover, a re-pair after an unpair) or pointing it at
    // another folder is prepared again, and a session left on the old folder gets replaced.
    it("prepares a pairing again once setup ran again or moved its folder", () => {
        const prepared = new Set<string>();
        markPrepared(prepared, pairing);
        const again = { ...pairing, syncToken: "t2" };
        const moved = { ...pairing, localDir: "/home/u/elsewhere" };
        expect(unpreparedSetups([again], prepared)).toEqual([again]);
        expect(unpreparedSetups([moved], prepared)).toEqual([moved]);
    });

    // `sync direction` rewrites only the pairing's direction, and the mode it decides is what the session is recreated for.
    it("prepares a project again once its direction switched, and never a workspace for one", () => {
        const project = { ...pairing, remoteDir: `${WORKSPACE_ROOT}/a`, project: true } as const;
        const prepared = new Set<string>();
        markPrepared(prepared, project);
        expect(unpreparedSetups([{ ...project, direction: "to-sandbox" }], prepared)).toEqual([]);
        const both = { ...project, direction: "both" } as const;
        expect(unpreparedSetups([both], prepared)).toEqual([both]);
        markPrepared(prepared, pairing);
        expect(unpreparedSetups([{ ...pairing, direction: "both" }], prepared)).toEqual([]);
    });
});

describe("strandedForwards", () => {
    // The gap that cost a dogfooding machine 30 live forward sessions against one mirrored port: the reconcile works
    // from the persisted baseline, which cannot see a session that baseline lost.
    it("names every forward Mutagen holds that this pass did not mirror", () => {
        expect(strandedForwards([5173, 35_373, 38_043], [{ port: 38_043, host: "127.0.0.1" }])).toEqual([5173, 35_373]);
    });
});

afterEach(() => {
    jest.restoreAllMocks();
});

const jsonResponse = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const ws = (port: number, host: "127.0.0.1" | "::1" = "127.0.0.1", command = "vite"): PortSummary => ({
    port,
    host,
    forwardable: true,
    kind: "workspace",
    title: "Vite dev server",
    purpose: "Started in one of your terminals.",
    origin: "terminal",
    command,
    forwarded: false,
});

// A recording executor so the reconcile logic tests without Mutagen: `free` decides the local-bind check, and `probed`
// is every port it was asked about.
const fakeExecutor = (
    free: (port: number) => boolean = () => true,
): { executor: ForwardExecutor; created: number[]; terminated: number[]; probed: number[] } => {
    const created: number[] = [];
    const terminated: number[] = [];
    const probed: number[] = [];
    return {
        created,
        terminated,
        probed,
        executor: {
            terminate: (port) => void terminated.push(port),
            create: async (summary) => await Promise.resolve(void created.push(summary.port)),
            isLocalPortFree: async (port) => {
                probed.push(port);
                return await Promise.resolve(free(port));
            },
        },
    };
};

const log = (): void => {};

// Nothing else on this machine is mirroring: the single-pairing case, and the default for these tests.
const unclaimed = new Map<number, string>();
// Nothing set aside on this device: the resting state every case below but the ignore ones runs under.
const nothingIgnored = new Set<number>();
// Nothing on this machine the bind probe cannot see: Docker answered and publishes nothing, and no port was busy last
// pass. Fresh each time, since reconcile keeps its grace clock in it.
const nothingHeld = (): LocalHolds => ({ docker: new Map(), wasBusy: new Set(), freeSince: new Map(), now: 0 });

// The wire schema also carries title/purpose/origin, unused by the mirror but required to parse.
const named = { title: "Vite dev server", purpose: "Started in one of your terminals.", origin: "terminal" as const };

describe("fetchWorkspaceListing", () => {
    const answering = (response: Response) => {
        const mock = jest.fn<typeof fetch>().mockResolvedValue(response);
        stubGlobal("fetch", mock);
        return mock;
    };
    const failure = async (response: Response): Promise<unknown> => {
        answering(response);
        return await fetchWorkspaceListing("https://s.example.dev", "ist_tok").catch((error: unknown) => error);
    };

    it("sends the sync token and returns only forwardable workspace-kind ports, with the heads the sandbox advertised", async () => {
        const heads = [{ repo: "intentic", branch: "main", tip: "a".repeat(40) }];
        const vite: PortSummary = { port: 47145, host: "::1", forwardable: true, kind: "workspace", command: "vite", forwarded: false, ...named };
        const fetchMock = answering(
            jsonResponse(200, {
                // A workspace bind on a loopback alias: Mutagen would dial 127.0.0.1 and never reach it, so it's dropped.
                ports: [vite, { ...vite, port: 4096, kind: "system" }, { ...vite, port: 9500, forwardable: false }],
                bridgeHeads: heads,
            }),
        );
        expect(await fetchWorkspaceListing("https://s.example.dev/", "ist_tok")).toEqual({ ports: [vite], bridgeHeads: heads });
        expect(fetchMock).toHaveBeenCalledWith("https://s.example.dev/ports", {
            headers: { "x-intentic-sync": "ist_tok" },
            // Bounded, because the watcher agent is sequential: an unbounded read here stalls the git bridge too.
            signal: expect.any(AbortSignal),
        });
        // A sandbox from before the field.
        answering(jsonResponse(200, { ports: [] }));
        expect(await fetchWorkspaceListing("https://s.example.dev", "ist_tok")).toEqual({ ports: [], bridgeHeads: undefined });
    });

    // Refusals count toward the pairing's own teardown, and the edge's word that the sandbox is gone marks it so
    // (2026-10-05): an outage read as either would take a live pairing down.
    it.each<[string, () => Response, [boolean, boolean]]>([
        ["401", () => new Response("unauthorized", { status: 401 }), [true, false]],
        ["403", () => new Response("forbidden", { status: 403 }), [true, false]],
        ["a bad gateway", () => new Response("bad gateway", { status: 502 }), [false, false]],
        ["the edge's unknown-sandbox", () => new Response("", { status: 502, headers: { "x-intentic-edge": "unknown-sandbox" } }), [false, true]],
        ["the edge's no-tunnel", () => new Response("", { status: 502, headers: { "x-intentic-edge": "no-tunnel" } }), [false, false]],
    ])("tells a revoked token and a deleted sandbox from an outage: %s", async (_what, response, [refused, gone]) => {
        const error = await failure(response());
        expect(error).toBeInstanceOf(Error);
        expect([error instanceof SyncAuthError, error instanceof SandboxGoneError]).toEqual([refused, gone]);
    });
});

describe("reportCarriers", () => {
    const pairing = (sandboxId: string, extra: Partial<Pairing> = {}): { readonly pairing: Pairing } => ({
        pairing: { sandboxUrl: `https://${sandboxId}.dev`, sandboxId, mode: "sync", syncToken: "tok", ...extra },
    });

    // A dead sandbox took 5,760 report posts a day, none of them logged.
    it("never posts to a sandbox said to be gone, nor to one whose daemon takes no reports", () => {
        const carried = reportCarriers([pairing("a"), pairing("b", { goneSince: 1 }), pairing("c")], new Set(["c"]));
        expect(carried.map((entry) => entry.pairing.sandboxId)).toEqual(["a"]);
    });
});

describe("reconcileForwards (minimal-touch)", () => {
    interface Pass {
        readonly current?: readonly MirroredPort[];
        readonly desired: readonly PortSummary[];
        readonly claimed?: readonly [number, string][];
        readonly ignored?: readonly number[];
        readonly busy?: readonly number[];
        readonly next: readonly MirroredPort[];
        readonly created?: readonly number[];
        readonly terminated?: readonly number[];
    }
    const at = (port: number): MirroredPort => ({ port, host: "127.0.0.1" });
    it.each<[string, Pass]>([
        // 3000 is untouched, so no connection through it drops; a new one is cleared of a stale session before its create.
        ["creates only what is new", { current: [at(3000)], desired: [ws(3000), ws(4321)], next: [at(3000), { ...at(4321), command: "vite" }], created: [4321], terminated: [4321] }],
        ["ends a port that stopped listening", { current: [at(3000), at(4321)], desired: [ws(3000)], next: [at(3000)], terminated: [4321] }],
        [
            "makes again a forward whose sandbox loopback family moved",
            { current: [at(3000)], desired: [ws(3000, "::1")], next: [{ port: 3000, host: "::1", command: "vite" }], created: [3000], terminated: [3000] },
        ],
        ["skips a port a local process holds, once its own stale session is cleared", { desired: [ws(5000)], busy: [5000], next: [], terminated: [5000] }],
        // Two sandboxes can serve the same port; only one owns it here, and the winner's forward is never torn down.
        ["yields a port another pairing mirrors", { desired: [ws(6480), ws(7000)], claimed: [[6480, "other"]], next: [{ ...at(7000), command: "vite" }], created: [7000], terminated: [7000] }],
        ["keeps its own forward though the port is claimed", { current: [at(3000)], desired: [ws(3000)], claimed: [[3000, "other"]], next: [at(3000)] }],
        ["never makes one for an ignored port", { desired: [ws(5440), ws(5173)], ignored: [5440], next: [{ ...at(5173), command: "vite" }], created: [5173], terminated: [5173] }],
        ["takes a live forward down once its port is ignored", { current: [at(5440)], desired: [ws(5440)], ignored: [5440], next: [], terminated: [5440] }],
    ])("%s", async (_what, { current = [], desired, claimed = [], ignored = [], busy = [], next, created: made = [], terminated: ended = [] }) => {
        const { executor, created, terminated } = fakeExecutor((port) => !busy.includes(port));
        expect(await reconcileForwards(executor, current, desired, new Map(claimed), new Set(ignored), nothingHeld(), log)).toEqual([...next]);
        expect([created, terminated]).toEqual([[...made], [...ended]]);
    });

    // shinobi-society on rog (2026-10-30): "mutagen forward exited with code 1" failed the whole pass, so the sandbox
    // counted as not answering and the forwards made before it went unrecorded, to be torn down by the next pass.
    it("keeps the forwards it made when another one's create fails, and leaves that port for the next pass", async () => {
        const { executor, created } = fakeExecutor();
        const failing: ForwardExecutor = {
            ...executor,
            create: async (summary) => {
                if (summary.port === 7878) {
                    throw new Error("mutagen forward exited with code 1");
                }
                await executor.create(summary);
            },
        };
        const lines: string[] = [];
        const say = (line: string): void => void lines.push(line);
        const next = await reconcileForwards(failing, [], [ws(5173), ws(7878), ws(7979)], unclaimed, nothingIgnored, nothingHeld(), say);
        expect(next.map((forward) => forward.port)).toEqual([5173, 7979]);
        expect(created).toEqual([5173, 7979]);
        expect(lines).toContain("  localhost:7878: forward not made this pass, trying again next pass: mutagen forward exited with code 1");
    });

});

// THE BIND PROBE SEES ONE INSTANT. On 2026-10-01 a WSL and Docker Desktop restart let it find the host's own Postgres
// port free (5440, a compose container that is `unless-stopped`) before Docker had published it again: the mirror took
// it, Docker's publish then failed for good, and the host's API read the sandbox's empty database.
describe("reconcileForwards (what the bind probe cannot see)", () => {
    const T0 = 1_700_000_000_000;
    const postgres = ws(5440, "127.0.0.1", "postgres");
    const composed = new Map([[5440, "intentic-postgres-1"]]);
    // Docker answered, and publishes nothing.
    const nothingPublished = new Map<number, string>();
    const busy5440: SkippedPort = { port: 5440, host: "127.0.0.1", reason: "busy", heldBy: undefined, command: "postgres" };

    // Passes as the watcher runs them (servePairing): each reads the busy rows the one before it recorded, starts from the
    // forwards it left, and one grace clock runs across them all.
    const passes = (executor: ForwardExecutor, desired: readonly PortSummary[], rows: readonly SkippedPort[]) => {
        const freeSince = new Map<number, number>();
        let current: readonly MirroredPort[] = [];
        let skipped = rows;
        return {
            freeSince,
            skipped: (): readonly SkippedPort[] => skipped,
            run: async (now: number, docker: LocalHolds["docker"]): Promise<MirroredPort[]> => {
                const holds = { docker, wasBusy: busyLastPass({ skippedPorts: skipped }), freeSince, now };
                const next = await reconcileForwards(executor, current, desired, unclaimed, nothingIgnored, holds, log);
                current = next;
                skipped = skippedPortsOf(desired, next, unclaimed, nothingIgnored);
                return next;
            },
        };
    };

    it("never mirrors a port a Docker container on this machine publishes, though the bind probe finds it free", async () => {
        const { executor, created, probed } = fakeExecutor();
        const desired = [postgres, ws(5173)];
        const next = await reconcileForwards(executor, [], desired, unclaimed, nothingIgnored, { ...nothingHeld(), docker: composed }, log);
        expect(next).toEqual([{ port: 5173, host: "127.0.0.1", command: "vite" }]);
        expect(created).toEqual([5173]);
        // Docker's answer stands over the probe's, which is never asked about the port.
        expect(probed).toEqual([5173]);
        // The container is not named in the record: it is the plain busy a report carries.
        expect(skippedPortsOf(desired, next, unclaimed, nothingIgnored)).toEqual([busy5440]);
    });

    // The forward the incident left behind: Docker never retries the publish it lost, so the forward is what gives way.
    it("takes down a live forward on a port Docker publishes, and creates nothing in its place", async () => {
        const terminated: number[] = [];
        // Nothing else may happen to the port: neither a probe nor a create is stubbed, so either would throw by name.
        const executor = unstubbed<ForwardExecutor>("executor", { terminate: (port) => void terminated.push(port) });
        const live: MirroredPort[] = [{ port: 5440, host: "127.0.0.1", command: "postgres" }];
        const next = await reconcileForwards(executor, live, [postgres], unclaimed, nothingIgnored, { ...nothingHeld(), docker: composed }, log);
        expect(next).toEqual([]);
        expect(terminated).toEqual([5440]);
    });

    // With or without Docker's answer: no docker on PATH, an engine down or restarting, a socket this user may not open.
    it.each([
        ["Docker publishing nothing", nothingPublished],
        ["Docker never answering", undefined],
    ])("holds off a port last found busy until it has stayed free for the whole grace, with %s", async (_what, docker) => {
        const { executor, created } = fakeExecutor();
        const watcher = passes(executor, [postgres], [busy5440]);
        expect(await watcher.run(T0, docker)).toEqual([]);
        expect(await watcher.run(T0 + BUSY_GRACE_MS - 1, docker)).toEqual([]);
        // Still the busy row, so the next pass, or an agent restarted now, still holds it off.
        expect([created, watcher.skipped()]).toEqual([[], [busy5440]]);
        expect(await watcher.run(T0 + BUSY_GRACE_MS, docker)).toEqual([{ port: 5440, host: "127.0.0.1", command: "postgres" }]);
        // The clock goes with the grace it measured.
        expect([created, watcher.skipped(), watcher.freeSince]).toEqual([[5440], [], new Map()]);
    });

    // Continuously free, that is: a holder seen in between, by the probe or through Docker, starts the grace over.
    it("starts the grace over each time the port is seen held again", async () => {
        let free = true;
        const { executor, created } = fakeExecutor(() => free);
        const watcher = passes(executor, [postgres], [busy5440]);
        await watcher.run(T0, nothingPublished);
        free = false;
        await watcher.run(T0 + 60_000, nothingPublished);
        free = true;
        await watcher.run(T0 + 2 * 60_000, nothingPublished);
        // A quarter of an hour since it was first seen free, but not since it was last seen held.
        expect(await watcher.run(T0 + BUSY_GRACE_MS, nothingPublished)).toEqual([]);
        await watcher.run(T0 + BUSY_GRACE_MS + 60_000, composed);
        await watcher.run(T0 + BUSY_GRACE_MS + 2 * 60_000, nothingPublished);
        expect(await watcher.run(T0 + 2 * BUSY_GRACE_MS + 2 * 60_000 - 1, nothingPublished)).toEqual([]);
        expect(created).toEqual([]);
        expect(await watcher.run(T0 + 2 * BUSY_GRACE_MS + 2 * 60_000, nothingPublished)).toEqual([
            { port: 5440, host: "127.0.0.1", command: "postgres" },
        ]);
        expect(created).toEqual([5440]);
    });

    // `unignore` hands the port back with its "ignored" row: nothing was seen holding it here, so nothing is waited out.
    it("mirrors a port somebody stopped ignoring as soon as it is free", async () => {
        const { executor, created } = fakeExecutor();
        const watcher = passes(executor, [postgres], [{ port: 5440, host: "127.0.0.1", reason: "ignored", command: "postgres" }]);
        expect(await watcher.run(T0, nothingPublished)).toEqual([{ port: 5440, host: "127.0.0.1", command: "postgres" }]);
        expect(created).toEqual([5440]);
    });
});

// A pairing's forwards bind their ports until its own pass, so a pairing listed before it finds them bound. Filed as
// busy, such a port would wait out the grace once its sibling let it go; filed as the sibling's, it is taken at once.
describe("whose forward a port is", () => {
    const first: Pairing = { sandboxUrl: "https://first.example.dev", sandboxId: "first", mode: "mirror" };
    const second: Pairing = {
        sandboxUrl: "https://second.example.dev",
        sandboxId: "second",
        mode: "mirror",
        mirroredPorts: [{ port: 5173, host: "127.0.0.1", command: "vite" }],
    };

    it("names a later pairing's forward as the holder before that pairing has passed, so nothing waits out the grace", () => {
        const holding = recordedForwards([first, second]);
        // `first` passes first and finds 5173 bound by `second`'s forward.
        const rows = skippedPortsOf([ws(5173)], [], othersHolding(holding, "first"), nothingIgnored);
        expect(rows).toEqual([{ port: 5173, host: "127.0.0.1", reason: "held-by-sandbox", heldBy: "second", command: "vite" }]);
        expect(busyLastPass({ skippedPorts: rows })).toEqual(new Set());
    });

    it("takes a finished pass's word over its record, and keeps the record of one that has not passed", () => {
        const holding = recordedForwards([first, second]);
        handOver(holding, "first", [{ port: 3000, host: "127.0.0.1" }]);
        expect(holding).toEqual(
            new Map([
                [5173, "second"],
                [3000, "first"],
            ]),
        );
        // `second` stopped serving 5173: its pass lets it go, and nobody holds it any more.
        handOver(holding, "second", []);
        expect(holding).toEqual(new Map([[3000, "first"]]));
    });
});

// Two resident agents fight: each reconciles the same forwards from its own baseline, tearing down and recreating
// each other's sessions. Every path that runs the agent directly (systemd unit, LaunchAgent, hand-run) must hit this
// guard.
describe("runForeground single-holder guard", () => {
    it("refuses when a live agent already holds the pidfile, before touching config or Mutagen", async () => {
        const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
        const pid = other.pid;
        if (pid === undefined) {
            throw new Error("the stand-in agent didn't start");
        }
        const held = await pidFileBody({ pid });
        try {
            await writeFile(runPidPath, held);
            const said: string[] = [];

            // Proves the guard runs first: everything past it reads config, dials sandboxes, and calls ensureMutagen(),
            // which
            // would try to download a release here.
            await runForeground((message) => said.push(message));

            expect(said.join("\n")).toContain(`already running (pid ${pid})`);
            // The incumbent keeps the pidfile: a refusing agent must not stamp its own pid over it.
            expect((await readFile(runPidPath, "utf8")).trim()).toBe(held);
        } finally {
            other.kill("SIGKILL");
        }
    });

    // A pidfile outlives the boot that wrote it, and pids restart low, so yesterday's watcher pid can be an unrelated
    // process this morning; only the boot stamp says whether a live pid is really this agent's.
    it("starts when the pidfile is from an earlier boot, however alive that pid happens to be now", async () => {
        const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
        const pid = other.pid;
        if (pid === undefined) {
            throw new Error("the stand-in agent didn't start");
        }
        try {
            await writeFile(runPidPath, JSON.stringify({ pid, boot: "id:0f9a1c3e-0000-4000-8000-000000000000" }));

            expect(await readResidentPid()).toBeUndefined();
        } finally {
            other.kill("SIGKILL");
        }
    });
});

describe("stopResident", () => {
    it("returns only once the agent is GONE, not merely signalled", async () => {
        // Shaped like the real agent: handles SIGTERM and takes a moment to wind down. An instant-dying stand-in
        // couldn't
        // distinguish "waited for it" from "signalled and moved on".
        const resident = spawn(
            process.execPath,
            ["-e", 'process.on("SIGTERM", () => setTimeout(() => process.exit(0), 300)); setInterval(() => {}, 1000); console.log("ready")'],
            { detached: true, stdio: ["ignore", "pipe", "ignore"] },
        );
        const pid = resident.pid;
        if (pid === undefined || resident.stdout === null) {
            throw new Error("the stand-in agent didn't start");
        }
        // Waits for the handler to be installed: signalling a still-booting process kills it outright, silently turning
        // this into a test that passes either way.
        await new Promise((ready) => resident.stdout?.once("data", ready));
        await writeFile(runPidPath, await pidFileBody({ pid }));

        await expect(stopResident()).resolves.toBe(pid);

        // setup replaces the agent binary this process is running, and on Windows a live one holds that file open.
        expect(() => process.kill(pid, 0)).toThrow();
        await expect(readFile(runPidPath, "utf8")).rejects.toThrow();
    });
});

// Unpairing one sandbox must leave every other pairing on the machine mirroring.
describe("retirePairingMirror", () => {
    it("terminates only the named sandbox's forwards, not a sibling pairing's, not a stranger's", async () => {
        const record = join(dirname(runPidPath), "terminated.txt");
        const fakeMutagen = join(dirname(runPidPath), "fake-mutagen.sh");
        await writeFile(
            fakeMutagen,
            `#!/bin/sh
if [ "$2" = "list" ]; then echo "intentic-fwd-sandbox-keep-5173 someone-elses-forward intentic-fwd-sandbox-drop-6480 intentic-fwd-sandbox-drop-7000"; exit 0; fi
if [ "$2" = "terminate" ]; then shift 2; echo "$@" > ${record}; exit 0; fi
exit 0
`,
            { mode: 0o755 },
        );

        await expect(retirePairingMirror(fakeMutagen, "sandbox-drop")).resolves.toBe(2);

        expect((await readFile(record, "utf8")).trim()).toBe("intentic-fwd-sandbox-drop-6480 intentic-fwd-sandbox-drop-7000");
    });
});

// Setting one port aside has to take effect on this call, not on the watcher's next pass: that pass is seconds away
// while the agent runs and never arrives while it does not, and until then the report would still claim the number.
describe("retireMirroredPort", () => {
    it("terminates that one forward and re-files its record as ignored", async () => {
        const record = join(dirname(runPidPath), "port-terminated.txt");
        const fakeMutagen = join(dirname(runPidPath), "port-mutagen.sh");
        await writeFile(fakeMutagen, `#!/bin/sh\nif [ "$2" = "terminate" ]; then shift 2; echo "$@" > ${record}; fi\nexit 0\n`, { mode: 0o755 });
        await upsertPairing({
            sandboxUrl: "https://work.example.dev/",
            sandboxId: "work",
            mode: "mirror",
            mirroredPorts: [
                { port: 5440, host: "127.0.0.1", command: "postgres" },
                { port: 5173, host: "127.0.0.1", command: "vite" },
            ],
        });

        await expect(retireMirroredPort(fakeMutagen, "work", 5440)).resolves.toBe(true);

        expect((await readFile(record, "utf8")).trim()).toBe(forwardSessionName("work", 5440));
        const held = (await readState()).pairings.find((pairing) => pairing.sandboxId === "work");
        // Only that port leaves; the sibling forward keeps its own connections.
        expect(held?.mirroredPorts).toEqual([{ port: 5173, host: "127.0.0.1", command: "vite" }]);
        // And it is still REPORTED, under the reason nobody tried, since that row is the only way back.
        expect(held?.skippedPorts).toEqual([{ port: 5440, host: "127.0.0.1", reason: "ignored", command: "postgres" }]);
    });
});

// A project on this machine's own engine has its ports forwarded straight into its container (endpoint.ts).
test("mutagenForwardArgs binds the port on 127.0.0.1 and dials the recorded loopback host over ssh or Docker, ::1 bracketed", () => {
    expect(mutagenForwardArgs({ name: "n", port: 6480, remote: { kind: "ssh", alias: "intentic-x" }, host: "127.0.0.1" }).slice(-2)).toEqual([
        "tcp:127.0.0.1:6480",
        "intentic-x:tcp:127.0.0.1:6480",
    ]);
    expect(mutagenForwardArgs({ name: "n", port: 5173, remote: { kind: "docker", container: "box" }, host: "::1" }).slice(-2)).toEqual([
        "tcp:127.0.0.1:5173",
        "docker://box:tcp:[::1]:5173",
    ]);
});

// THE LOOP'S PULSE (heartbeat.ts): stamped as the loop moves, gone when it ends on purpose, and read by the report only
// while something is paired.
describe("the sync loop's heartbeat", () => {
    const stamped = async (): Promise<string | undefined> => await readFile(mirrorHeartbeatPath, "utf8").catch(() => undefined);
    const settle = async (): Promise<void> => await new Promise((resolve) => setTimeout(resolve, 50));

    it("stamps as the loop moves, at most once per beat, and goes when the loop ends on purpose", async () => {
        let now = 1_000_000;
        const heartbeat = createHeartbeat(() => now);
        // A stamp the beat owes is waited for, not slept on: the atomic write outlasted a fixed 50 ms on a loaded
        // CI runner (run 41212535094). Only the beat it must NOT write is judged after a plain settle.
        heartbeat.moved();
        await waitFor(async () => expect(await stamped()).toBe("1000000"), SETTLES);
        now += 1_000;
        heartbeat.moved();
        await settle();
        expect(await stamped()).toBe("1000000");
        now += 5_000;
        heartbeat.moved();
        await waitFor(async () => expect(await stamped()).toBe("1006000"), SETTLES);
        await stopHeartbeat();
        expect(await stamped()).toBeUndefined();
        // Nothing there to remove is no failure.
        await stopHeartbeat();
    });
});

// An agent's own server stays in the sandbox: a scratch server took the owner's 7878 on his own localhost.
describe("mirrorsByDefault", () => {
    it("leaves out a port an agent's shell or job holds, unless the job was left running for the owner", () => {
        const owner = { conversationId: "wise-cinder-95ng" };
        expect([
            mirrorsByDefault({}),
            mirrorsByDefault({ owner }),
            mirrorsByDefault({ owner: { ...owner, jobId: "j1", label: "Scratch server" } }),
            mirrorsByDefault({ owner, job: { ...owner, jobId: "j1", label: "Dev server" } }),
        ]).toEqual([true, false, false, true]);
    });
});

// The machine agent dials a sandbox's daemon at its band port: a sandbox listening on another's would take its traffic.
describe("mirrorable", () => {
    it("leaves out every port of the local-daemon band, derived from the band's own edges", () => {
        const first = localDaemonPort("000000000000");
        const last = localDaemonPort("000f9f000000");
        expect([first - 1, first, last, last + 1, 5173].map((port) => mirrorable({ port }))).toEqual([true, false, false, true, true]);
    });
});
