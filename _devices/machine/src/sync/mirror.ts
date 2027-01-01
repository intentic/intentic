import net from "node:net";
import { mapPool } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { plural } from "@intentic/base/format";
import type { Log } from "@intentic/local-agent";
import { type DeviceReport, type PortSkipReason, WATCHER_STALL_MS } from "@intentic/sandbox-contract/schemas/devices";
import { type BridgeHead, SyncPortsListSchema } from "@intentic/sandbox-contract/schemas/bridge-heads";
import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import { isLocalDaemonPort } from "@intentic/sandbox-run";
import {
    type MirroredPort,
    type Pairing,
    pairingKey,
    pairingTransport,
    readState,
    removePairing,
    retireLegacyPairings,
    setSandboxGone,
    setSwapSince,
    setUnreachableSince,
    type SkippedPort,
    updateState,
} from "./config.js";
import { pairingEndpoint } from "./endpoint.js";
import { runProcess } from "./exec.js";
import { candidateBases, createDaemonBases, type DaemonBases, type Dialed, dialedPairings } from "../daemon-base.js";
import { answeredGone, goneStep, SandboxGoneError } from "./gone.js";
import { checkContainers, checkKeptHere, type FateSeams, sandboxAnswered, sandboxSaidGone } from "./gone-watch.js";
import { retireSandbox } from "./retire.js";
import { readSwaps } from "../device/sandbox-rounds/ic-swaps.js";
import type { SwapRecord } from "../device/sandbox-rounds/swap-records.js";
import { type PublishedPorts, publishedPortsReader } from "./docker-ports.js";
import { realBridgeExec, realLocalMemo, runGitBridge } from "./bridge/git-bridge.js";
import { type HoldMemory, holdsSync, holdWhenMoved, recordOf, RELEASE_FORWARDS_MS, settledFromStep, shouldReleaseForwards, swapBegan, swapStep, syncHeld, syncHolds, UNREACHABLE_HOLD_MS } from "./holds.js";
import { createHeartbeat, stopHeartbeat } from "./heartbeat.js";
import { guardDisks } from "./low-disk.js";
import {
    ensureSyncSession,
    existingSyncSessions,
    forwardedPorts,
    forwardSessionName,
    healDerivedConflicts,
    listSessionNames,
    MUTAGEN_CALL_TIMEOUT_MS,
    mutagenForwardArgs,
    ourForwardSessions,
    type PassListing,
    passListing,
    readAllSessions,
    type RelabelBudget,
    relabelBudget,
    retireOrphanSessions,
    runMutagenAsync,
    sayDaemonEventsTo,
    sessionLabels,
    startMutagenDaemon,
    syncMode,
    syncSessionNames,
} from "./mutagen.js";
import { ensureMutagen, repairAgentBundle } from "./binary/mutagen-binary.js";
import { moveOffSharedMutagen } from "./mutagen-move.js";
import { quieted } from "./repeats.js";
import { asleepSandboxes, noteSleeps } from "./asleep.js";
import { createWatcherWaker } from "./wake.js";
import { type ChangeFollow, createChangeFollow } from "./changes/change-follow.js";
import { deviceReport, scopedReport } from "./report.js";
import { pairingSshConfig, writeManagedSshConfig } from "./ssh.js";
import { createTunnelPool, tunnelTargets } from "./tunnel.js";

// Mirrors every workspace port in a paired sandbox onto the same port on this machine's localhost, over Mutagen
// TCP forwards on the enrolled SSH transport; a resident watcher polls each daemon's /ports to pick up new servers.
// One watcher serves every pairing off the same re-read pairing list, so adds/revokes take effect next tick.

// How often the watcher re-reads a sandbox's ports; fast enough to catch a fresh dev server quickly.
const POLL_MS = 5000;

// Bounds the ports read; the agent is sequential, so a hang here delays every later pairing too.
const PORTS_TIMEOUT_MS = 10_000;

// How many ticks between repo-list refreshes; the repo set rarely changes, sparing a round trip most ticks.
const REPO_LIST_EVERY_TICKS = 12;

// How often reports go out; slower than POLL_MS since a report costs a `mutagen sync list` per pairing. It rides
// the tick agent rather than its own timer, so it can never outlive a stopped watcher.
const REPORT_EVERY_TICKS = 3;

// A report is small; anything slower than this is a tunnel problem, and the next pass is seconds away.
const REPORT_TIMEOUT_MS = 10_000;

// Consecutive rejected polls before a pairing counts as revoked and gets dropped.
const REVOKED_POLLS = 3;

// How long a pairing whose polls keep failing waits for its next one. The read is also the pairing's liveness probe,
// so it never stops; but for a sandbox reached over its public URL each one is a DNS lookup and a TLS handshake
// across the internet, and one dogfooding machine made that call every 13 seconds for 59 hours against a sandbox
// that had ceased to exist. Zero means "poll this tick, like anything healthy".
const pollBackoffMs = (unreachableForMs: number): number =>
    unreachableForMs < 60_000 ? 0 : unreachableForMs < 10 * 60_000 ? 30_000 : 5 * 60_000;

/** When a pairing's polls started failing and when one was last attempted: the whole memory the backoff needs. */
interface Unreachable {
    readonly since: number;
    readonly lastTried: number;
}

// Whether this tick owes a failing pairing a poll. Pure so the ladder above is a rule with a test rather than a
// comparison buried in the agent.
export const pollDue = (held: Unreachable | undefined, now: number): boolean =>
    held === undefined || now - held.lastTried >= pollBackoffMs(now - held.since);

// The daemon's definitive 401/403 "token not enrolled" answer, distinct from transient failures: revocation drops
// the pairing, a blip retries next tick.
export class SyncAuthError extends Error {}

// What one poll of a sandbox's /ports answers this device: its forwardable workspace ports, and, from a sandbox since
// 2026-11-24, each repository's branch and tip for the git bridge (absent from an older one).
export interface WorkspaceListing {
    readonly ports: PortSummary[];
    readonly bridgeHeads: readonly BridgeHead[] | undefined;
}

// Fetches a sandbox's listening workspace ports over its sync token, filtering out system ports and non-forwardable
// binds (e.g. a loopback alias Mutagen can't dial).
export const fetchWorkspaceListing = async (base: string, syncToken: string): Promise<WorkspaceListing> => {
    const response = await fetch(`${base.replace(/\/$/, "")}/ports`, {
        headers: { "x-intentic-sync": syncToken },
        signal: AbortSignal.timeout(PORTS_TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) {
        throw new SyncAuthError(
            "the sandbox rejected the sync token: set the sync up again from Devices in your browser to mint a fresh one.",
        );
    }
    // The edge's own verdict, read on every answer that is not OK (gone.ts): a sandbox the platform no longer has is
    // not an outage to wait out.
    if (answeredGone(response)) {
        throw new SandboxGoneError(`the platform says this sandbox no longer exists (${response.status}): ${await response.text()}`);
    }
    if (!response.ok) {
        throw new Error(`reading the sandbox's ports failed (${response.status}): ${await response.text()}`);
    }
    const listed = SyncPortsListSchema.parse(await response.json());
    return { ports: listed.ports.filter((port) => port.kind === "workspace" && port.forwardable), bridgeHeads: listed.bridgeHeads };
};

// AN AGENT'S OWN SERVER STAYS IN THE SANDBOX (2026-11-03). A port the sandbox names an agent's (PortSummary.owner: its
// shell, or a background job it ran) is left off this device's localhost, unless the agent left it running for the
// owner (`job`) or the owner asked for it here (`intentic sync mirror include --port`). In the owner's shinobi
// workspace an agent's scratch server took 7878, the port his own game client dials, and the mirror put it on his
// localhost in place of the server he meant to reach. Left out of the wanted set altogether, so it is neither
// mirrored nor reported as skipped: the sandbox's ports list says whose it is.
export const mirrorsByDefault = (port: Pick<PortSummary, "owner" | "job">): boolean => port.owner === undefined || port.job !== undefined;

// (2026-11-24) A PORT IN THE LOCAL-DAEMON BAND IS NEVER MIRRORED, asked for or not. This agent dials a sandbox's daemon
// at 127.0.0.1:<its band port> (daemon-base.ts), so a sandbox listening on another sandbox's band port would have this
// machine's localhost send that sandbox's traffic, its credentials' first frames included, to the wrong sandbox. The
// daemon-base proof refuses such a listener anyway; leaving the band alone keeps the port free for the daemon it is for.
export const mirrorable = (port: Pick<PortSummary, "port">): boolean => !isLocalDaemonPort(port.port);

// Whether the local port is free; called only after terminating this pairing's own prior forward and ruling out
// other pairings, so a conflict is genuinely foreign. One instant's answer: a holder in the middle of a restart reads
// as free, which is what `LocalHolds` is for.
const localPortFree = (port: number): Promise<boolean> =>
    new Promise((resolvePort) => {
        const probe = net.createServer();
        probe.once("error", () => resolvePort(false));
        probe.listen(port, "127.0.0.1", () => probe.close(() => resolvePort(true)));
    });

// The side-effecting operations reconcile drives, injectable so the reconcile logic unit-tests without Mutagen.
export interface ForwardExecutor {
    readonly terminate: (port: number) => void | Promise<void>;
    // Must stay async: dialing the sandbox here rides the transport this process itself serves (exec.ts).
    readonly create: (summary: PortSummary) => Promise<void>;
    readonly isLocalPortFree: (port: number) => Promise<boolean>;
}

// The real executor: forward sessions are named per sandbox+port, so reconcile can target them without listing
// and one pairing's teardown can't reach another's.
const mutagenExecutor = (mutagen: string, pairing: Pairing, log: Log, onMutated?: () => void): ForwardExecutor => ({
    terminate: async (port) => {
        onMutated?.();
        await runProcess(mutagen, ["forward", "terminate", forwardSessionName(pairing.sandboxId, port)], {
            timeoutMs: MUTAGEN_CALL_TIMEOUT_MS,
        });
    },
    create: async (summary) => {
        onMutated?.();
        await runMutagenAsync(
            mutagen,
            mutagenForwardArgs({
                name: forwardSessionName(pairing.sandboxId, summary.port),
                port: summary.port,
                remote: pairingEndpoint(pairing),
                host: summary.host,
                labels: sessionLabels(pairing.sandboxId, "forward"),
            }),
            log,
        );
    },
    isLocalPortFree: localPortFree,
});

// How long a port this machine was seen holding has to stay free before it is mirrored: well past the minutes Docker
// Desktop takes to restart and bring its containers back, the window in which the bind probe finds a held port free.
export const BUSY_GRACE_MS = 15 * 60_000;

/** What a pass knows of this machine's own holders of a port, beyond the bind probe's one instant. */
export interface LocalHolds {
    // Host ports this machine's Docker engine publishes, with the containers publishing them (for the log line only);
    // undefined when Docker could not be asked, which leaves the grace below to hold the line alone.
    readonly docker: PublishedPorts | undefined;
    // The ports the last pass that listed them found busy: the pairing's persisted skip set, so an agent restarted
    // while their holder was down still knows. One of these is mirrored only once it has stayed free for BUSY_GRACE_MS.
    readonly wasBusy: ReadonlySet<number>;
    // When this process first saw each of those free (and unpublished) again. Kept by reconcile, in memory only: a
    // restarted agent starts the grace over, which is the cautious way round.
    readonly freeSince: Map<number, number>;
    readonly now: number;
}

// The teardown half, split out so each half stays readable: every live forward this pass drops, and the reason it
// says out loud. Ignored leads, since the owner's standing answer outranks whatever else became true of the number.
const retireForwards = async (
    executor: ForwardExecutor,
    current: readonly MirroredPort[],
    desiredByPort: ReadonlyMap<number, PortSummary>,
    ignored: ReadonlySet<number>,
    docker: PublishedPorts | undefined,
    log: Log,
): Promise<void> => {
    for (const mirrored of current) {
        const match = desiredByPort.get(mirrored.port);
        const publishers = docker?.get(mirrored.port);
        if (ignored.has(mirrored.port)) {
            await executor.terminate(mirrored.port);
            log(`  localhost:${mirrored.port}: stopped (this device is set not to mirror that port)`);
        } else if (publishers !== undefined) {
            // What a forward taken while Docker restarted leaves behind: the container's own publish failed, Docker never
            // retries it, and whatever dials the port reaches the sandbox instead.
            await executor.terminate(mirrored.port);
            log(`  localhost:${mirrored.port}: stopped (a Docker container on this machine publishes that port: ${publishers})`);
        } else if (match === undefined) {
            await executor.terminate(mirrored.port);
            log(`  localhost:${mirrored.port}: stopped (no longer listening in the sandbox)`);
        } else if (match.host !== mirrored.host) {
            await executor.terminate(mirrored.port); // family moved: the fresh session below dials the new address
        }
    }
};

// Whether a port none of this device's mirroring holds may be forwarded now: free to bind this instant and, if the last
// pass found it busy, free ever since this process first saw it so, for the whole grace. Says why not.
const mayTake = async (executor: ForwardExecutor, summary: PortSummary, holds: LocalHolds, log: Log): Promise<boolean> => {
    const listening = summary.command ?? "unknown process";
    if (!(await executor.isLocalPortFree(summary.port))) {
        holds.freeSince.delete(summary.port);
        log(`  localhost:${summary.port} is busy on this machine: skipped (${listening})`);
        return false;
    }
    if (!holds.wasBusy.has(summary.port)) {
        return true;
    }
    const since = holds.freeSince.get(summary.port) ?? holds.now;
    holds.freeSince.set(summary.port, since);
    if (holds.now - since >= BUSY_GRACE_MS) {
        return true;
    }
    log(
        `  localhost:${summary.port} was busy on this machine until recently: holding off until it has stayed free for ${BUSY_GRACE_MS / 60_000} minutes (${listening})`,
    );
    return false;
};

// Minimal-touch reconcile: leaves unchanged forwards alone, terminates vanished ports, (re)creates new or
// family-moved ones. `claimedBy` names ports other pairings already hold; first-paired wins a contested port.
// `ignored` is the owner's own standing answer for a number on this device (config.ts `setPortIgnored`), and it is
// checked before everything else: a port nobody may take is not a contest to resolve, so no free-check is spent on it
// and no forward of it survives the switch being thrown. A port this machine's Docker publishes comes next, on the same
// terms. `holds` is what the bind probe cannot see: a holder that is down for a moment, Docker's or any other.
export const reconcileForwards = async (
    executor: ForwardExecutor,
    current: readonly MirroredPort[],
    desired: readonly PortSummary[],
    claimedBy: ReadonlyMap<number, string>,
    ignored: ReadonlySet<number>,
    holds: LocalHolds,
    log: Log,
): Promise<MirroredPort[]> => {
    const desiredByPort = new Map(desired.map((port) => [port.port, port]));
    await retireForwards(executor, current, desiredByPort, ignored, holds.docker, log);
    const currentByPort = new Map(current.map((mirrored) => [mirrored.port, mirrored]));
    const next: MirroredPort[] = [];
    for (const summary of desired) {
        // First, and before the unchanged-forward shortcut below: a live forward on a newly-ignored port was just
        // terminated above, and keeping it in `next` would make the following pass believe it is still up.
        if (ignored.has(summary.port)) {
            continue;
        }
        // The same for a port Docker publishes, and it counts as busy: the grace starts over once Docker lets it go.
        const publishers = holds.docker?.get(summary.port);
        if (publishers !== undefined) {
            holds.freeSince.delete(summary.port);
            log(
                `  localhost:${summary.port} is published by a Docker container on this machine (${publishers}): skipped (${summary.command ?? "unknown process"})`,
            );
            continue;
        }
        const existing = currentByPort.get(summary.port);
        if (existing !== undefined && existing.host === summary.host) {
            next.push(existing); // unchanged: the live forward keeps its connections
            continue;
        }
        const heldBy = claimedBy.get(summary.port);
        if (heldBy !== undefined) {
            log(`  localhost:${summary.port} is already mirrored from ${heldBy}: skipped (${summary.command ?? "unknown process"})`);
            continue;
        }
        if (existing === undefined) {
            // A genuinely new port: clears any leftover session from a crashed run before the free-check.
            executor.terminate(summary.port);
        }
        // a handful of ports; sequenced keeps the log readable
        if (!(await mayTake(executor, summary, holds, log))) {
            continue;
        }
        // (2026-10-30) A CREATE THAT FAILS COSTS ITS OWN PORT, NOT THE PASS. Thrown out of here it failed the whole pass:
        // the forwards made before it this pass went unrecorded, so the next pass took them for a crashed run's leftovers
        // and terminated them (cutting what they carried), and the sandbox, whose ports poll had just answered, counted
        // as not answering, which with a probation record standing read as a swap (shinobi-society on rog: "mutagen
        // forward exited with code 1", then "being swapped"). Left out of `next`, the port is tried again next pass.
        try {
            // a handful of ports, and each create dials the
            // sandbox over this process's own transport; sequencing keeps the log readable
            await executor.create(summary);
        } catch (error) {
            log(`  localhost:${summary.port}: forward not made this pass, trying again next pass: ${errorMessage(error)}`);
            continue;
        }
        // Only once the forward exists: a create that failed leaves the grace served, so the next pass tries at once.
        holds.freeSince.delete(summary.port);
        next.push({ port: summary.port, host: summary.host, command: summary.command });
        log(`  localhost:${summary.port} ← ${summary.command ?? "unknown process"}`);
    }
    return next;
};

// How often the watcher asks Mutagen what it is actually holding. The reconcile above works from the persisted
// baseline, which is right for the ordinary add and remove and blind to a session that baseline lost.
const STRANDED_SWEEP_EVERY_TICKS = 12;

// Forwards Mutagen holds that this pass did not mirror. Kept pure and beside the reconcile because what the gap cost,
// measured on a dogfooding machine, was not one stale port: 30 live forward sessions against a single mirrored one,
// each holding a localhost port and its own SSH connection over the transport this agent itself serves, until new
// connections stopped opening and the git bridge could not run at all — which the watcher then retried every five
// seconds for two days. Terminating the 29 strays fixed it in one pass.
export const strandedForwards = (held: readonly number[], mirrored: readonly MirroredPort[]): number[] => {
    const kept = new Set(mirrored.map((forward) => forward.port));
    return held.filter((port) => !kept.has(port));
};

// The sweep itself. Only ever called with a `mirrored` list a successful reconcile just produced: against a stale
// record this would tear down live forwards. Uses a pass-shared forward listing and batches terminations in one call.
const sweepStrandedForwards = async (
    mutagen: string,
    sandboxId: string,
    mirrored: readonly MirroredPort[],
    log: Log,
    forwardListing: PassForwardListing,
): Promise<void> => {
    // A listing that did not answer is not "nothing held": nothing is swept on it.
    const listed = await forwardListing.read();
    const held = listed === undefined ? undefined : await forwardedPorts(mutagen, sandboxId, listed);
    const stranded = held === undefined ? [] : strandedForwards(held, mirrored);
    if (stranded.length === 0) {
        return;
    }
    forwardListing.invalidate();
    await runProcess(
        mutagen,
        ["forward", "terminate", ...stranded.map((port) => forwardSessionName(sandboxId, port))],
        { timeoutMs: MUTAGEN_CALL_TIMEOUT_MS },
    );
    for (const port of stranded) {
        log(`  localhost:${port}: stopped (this device was still holding a forward for it)`);
    }
};

// Whether two port lists hold the same rows, in any order.
const sameRows = <Row>(a: readonly Row[], b: readonly Row[], key: (row: Row) => string): boolean => {
    const seen = new Set(a.map(key));
    return a.length === b.length && b.every((row) => seen.has(key(row)));
};

const mirrorKey = (mirrored: MirroredPort): string => `${mirrored.port}:${mirrored.host}`;

// The reason is part of the key: a port going from contended to ignored keeps its number and its holder, and a set
// that could not tell those apart would leave the report saying the old thing until something else moved.
const skippedKey = (skipped: SkippedPort): string => `${skipped.port}:${skipped.reason}:${skipped.heldBy ?? ""}`;

// Ports this pairing wanted but didn't get, derived from what reconcile already decided rather than returned
// separately, so reconcileForwards stays a pure port-set function. Persisted so a skip is visible off the log.
// An ignored port is still listed: it is the only row the switch can be thrown back from, and dropping it would make
// a choice somebody made look like a port the sandbox stopped serving. "busy" covers every holder on this machine: a
// bind now, a Docker publish, a grace still being served. It is also the next pass's memory (`busyLastPass`), and no
// new reason is minted for the other two, since a daemon or an editor older than it would refuse the whole report.
export const skippedPortsOf = (
    desired: readonly PortSummary[],
    mirrored: readonly MirroredPort[],
    claimedBy: ReadonlyMap<number, string>,
    ignored: ReadonlySet<number>,
): SkippedPort[] => {
    const got = new Set(mirrored.map((port) => port.port));
    return desired
        .filter((summary) => !got.has(summary.port))
        .map((summary): SkippedPort => {
            const heldBy = claimedBy.get(summary.port);
            // Ignored outranks the rest because reconcile never tried: no contest was entered and no bind measured,
            // so the other two reasons are not facts about this pass at all.
            const reason: PortSkipReason = ignored.has(summary.port) ? "ignored" : heldBy === undefined ? "busy" : "held-by-sandbox";
            return {
                port: summary.port,
                host: summary.host,
                reason,
                heldBy: reason === "held-by-sandbox" ? heldBy : undefined,
                command: summary.command,
            };
        });
};

// Whose forward each port is, off every pairing's record as a tick begins. A pairing's forwards bind their ports until
// its own pass says otherwise, so a pairing listed before it finds them bound: named here, such a port is filed as held
// by that sandbox rather than as busy, which would make it wait out the grace once that sandbox let it go.
export const recordedForwards = (pairings: readonly Pick<Pairing, "sandboxId" | "mirroredPorts">[]): Map<number, string> =>
    new Map(pairings.flatMap((held) => (held.mirroredPorts ?? []).map((port) => [port.port, held.sandboxId] as const)));

// One finished pass's word on its own forwards, in place of its record's. A pass that failed says nothing: its forwards
// are still up, and its record still speaks for them.
export const handOver = (holding: Map<number, string>, sandboxId: string, mirrored: readonly MirroredPort[]): void => {
    for (const [port, holder] of holding) {
        if (holder === sandboxId) {
            holding.delete(port);
        }
    }
    for (const port of mirrored) {
        holding.set(port.port, sandboxId);
    }
};

// The forwards one pairing's skips are named off: every pairing's but its own.
export const othersHolding = (holding: ReadonlyMap<number, string>, sandboxId: string): ReadonlyMap<number, string> =>
    new Map([...holding].filter(([, holder]) => holder !== sandboxId));

// Persists one pairing's ports, leaving every other pairing's alone: avoids clobbering a concurrent `setup`'s
// write with this tick's stale read.
const savePorts = async (key: string, mirroredPorts: readonly MirroredPort[], skippedPorts: readonly SkippedPort[]): Promise<void> =>
    await updateState((state) => ({
        pairings: state.pairings.map((held) => (pairingKey(held) === key ? { ...held, mirroredPorts, skippedPorts } : held)),
    }));

// The whole of a pass for a pairing whose mirroring is off: torn down once, right after the switch flips, so later
// passes find nothing left and cost a length check. Logged in the switch's own words, since reconcile's "no longer
// listening" would misdescribe a sandbox still serving those ports.
const retireSwitchedOff = async (mutagen: string, pairing: Pairing, log: Log): Promise<void> => {
    const mirrored = pairing.mirroredPorts ?? [];
    if (mirrored.length === 0 && (pairing.skippedPorts ?? []).length === 0) {
        return;
    }
    await retirePairingMirror(mutagen, pairing.sandboxId);
    log(`  ${pairing.sandboxId}: port mirroring is off on this device; took ${plural(mirrored.length, "port")} off localhost.`);
};

// The ports this pairing's last pass found busy, read off its persisted skip set: what an agent restarted while their
// holder was down still knows of them. Only that reason counts, so a port somebody stopped ignoring, or one a sibling
// sandbox held, is taken as soon as it is free, as before.
export const busyLastPass = (pairing: Pick<Pairing, "skippedPorts">): ReadonlySet<number> =>
    new Set((pairing.skippedPorts ?? []).filter((skipped) => skipped.reason === "busy").map((skipped) => skipped.port));

/** What the watcher keeps across passes about this machine's own holders of a port. */
interface HolderMemory {
    // Docker's answer, asked at most every DOCKER_ANSWER_MS and never throwing (docker-ports.ts).
    readonly dockerPorts: () => Promise<PublishedPorts | undefined>;
    // Per pairing, when each port its last pass found busy was first seen free again (`LocalHolds.freeSince`).
    readonly freeSince: Map<string, Map<number, number>>;
}

const holdsFor = async (memory: HolderMemory, pairing: Pairing): Promise<LocalHolds> => {
    const freeSince = memory.freeSince.get(pairing.sandboxId) ?? new Map<number, number>();
    memory.freeSince.set(pairing.sandboxId, freeSince);
    return { docker: await memory.dockerPorts(), wasBusy: busyLastPass(pairing), freeSince, now: Date.now() };
};

interface PassForwardListing {
    readonly read: () => Promise<string | undefined>;
    readonly invalidate: () => void;
}

const passForwardListing = (mutagen: string): PassForwardListing => {
    let held: Promise<string | undefined> | undefined;
    return {
        read: async () => {
            if (held !== undefined) {
                return await held;
            }
            const pending = listSessionNames(mutagen, "forward");
            held = pending;
            const answer = await pending;
            if (answer === undefined && held === pending) {
                held = undefined;
            }
            return answer;
        },
        invalidate: () => {
            held = undefined;
        },
    };
};

// One pairing's pass: reconciles its port forwards and returns what it ended up mirroring, so the caller can mark
// those ports claimed for pairings after it, with what the sandbox advertised for the git bridge. A SyncAuthError
// propagates for the caller to count.
const servePairing = async (
    context: PassContext,
    pairing: Pairing,
    base: string,
    prefetched?: Promise<WorkspaceListing>,
): Promise<{ readonly mirrored: readonly MirroredPort[]; readonly bridgeHeads: readonly BridgeHead[] | undefined }> => {
    const { mutagen, claimedBy, holding, holders, forwardListing, say: log } = context;
    const baseline = pairing.mirroredPorts ?? [];
    // Ports are polled even with mirroring off: the read doubles as the pairing's liveness probe and the only way a
    // revoked enrollment is noticed. The switch only changes what's done with the answer.
    const { ports, bridgeHeads } =
        pairing.syncToken === undefined
            ? { ports: [], bridgeHeads: undefined }
            : prefetched !== undefined
              ? await prefetched
              : await fetchWorkspaceListing(base, pairing.syncToken);
    if (pairing.mirrorOff === true) {
        await retireSwitchedOff(mutagen, pairing, log);
        return { mirrored: [], bridgeHeads };
    }
    const ignored = new Set(pairing.ignoredPorts ?? []);
    const included = new Set(pairing.includedPorts ?? []);
    const wanted = ports.filter((port) => mirrorable(port) && (mirrorsByDefault(port) || included.has(port.port)));
    // Skip querying Docker published ports when there are neither existing forwards nor wanted ports to check.
    if (baseline.length === 0 && wanted.length === 0) {
        if ((pairing.skippedPorts ?? []).length > 0) {
            await savePorts(pairingKey(pairing), [], []);
        }
        return { mirrored: [], bridgeHeads };
    }
    const holds = await holdsFor(holders, pairing);
    const next = await reconcileForwards(
        mutagenExecutor(mutagen, pairing, log, forwardListing.invalidate),
        baseline,
        wanted,
        claimedBy,
        ignored,
        holds,
        log,
    );
    // Named off every sibling's forwards, not only those of the pairings this tick has passed (`recordedForwards`).
    const skipped = skippedPortsOf(wanted, next, othersHolding(holding, pairing.sandboxId), ignored);
    // Either set changing triggers a write, even a port flipping mirrored-to-contended without changing set size.
    if (!sameRows(baseline, next, mirrorKey) || !sameRows(pairing.skippedPorts ?? [], skipped, skippedKey)) {
        await savePorts(pairingKey(pairing), next, skipped);
    }
    return { mirrored: next, bridgeHeads };
};

// The pairings whose sandbox is posted a report: those with a token, unless the sandbox takes none.
// (2026-10-05) Never to a sandbox said to be gone: a dead sandbox took 5,760 report posts a day, none of them logged.
export const reportCarriers = <T extends { readonly pairing: Pick<Pairing, "sandboxId" | "syncToken" | "goneSince"> }>(
    dialed: readonly T[],
    unsupported: ReadonlySet<string>,
): T[] => dialed.filter(({ pairing }) => pairing.syncToken !== undefined && pairing.goneSince === undefined && !unsupported.has(pairing.sandboxId));

// One sandbox's slice of the report, posted to it over the pairing's token.
const sendReport = async (base: string, pairing: Pick<Pairing, "sandboxId" | "syncToken">, report: DeviceReport): Promise<Response> =>
    await fetch(`${base.replace(/\/$/, "")}/system/sync/report`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-intentic-sync": pairing.syncToken ?? "" },
        body: JSON.stringify(scopedReport(report, pairing.sandboxId)),
        signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
    });

// Reports each sandbox's folders/ports/liveness to that sandbox, scoped per sandbox so none leaks to another.
// Best-effort telemetry: failures are logged (quietly, repeats.ts) and dropped; a definitive 404 retires reporting for
// that sandbox, and the edge's "no such sandbox" marks it gone (`gone`).
const REPORT_CONCURRENCY = 8;

const postReports = async (
    dialed: readonly Dialed<Pairing>[],
    mutagen: string,
    unsupported: Set<string>,
    fate: FateSeams,
    listing: PassListing,
): Promise<void> => {
    const log = fate.say;
    const reportable = reportCarriers(dialed, unsupported);
    if (reportable.length === 0) {
        return;
    }
    const report = await deviceReport(mutagen, listing.read);
    await mapPool(reportable, REPORT_CONCURRENCY, async ({ pairing, base }) => {
        try {
            const response = await sendReport(base, pairing, report);
            // 404 means a daemon predating machine reports; that never heals, so stop asking and say so once.
            if (response.status === 404) {
                unsupported.add(pairing.sandboxId);
                log(`  ${pairing.sandboxId}: this sandbox is running a daemon without machine reports, its Devices view will stay empty.`);
            } else if (answeredGone(response)) {
                await sandboxSaidGone(fate, pairing.sandboxId, "edge");
            } else if (!response.ok) {
                log(`  ${pairing.sandboxId}: report not taken (${response.status})`);
            }
        } catch (error) {
            log(`  ${pairing.sandboxId}: report skipped: ${errorMessage(error)}`);
        }
    });
};

// Isolates one fallible step: a rejection here costs only this step, not the whole agent, and is always logged.
const guard = async (log: Log, what: string, step: () => void | Promise<void>): Promise<boolean> => {
    try {
        await step();
        return true;
    } catch (error) {
        log(`  ${what} failed: ${errorMessage(error)}`);
        return false;
    }
};

// How often file sync that has not reached this build's rules tries again; other pairings aren't rechecked every tick.
const SESSION_RETRY_EVERY_TICKS = 60;

// How often the heal reads a pairing's conflicts. Slower than POLL_MS because it costs a `mutagen sync list` per
// pairing and nothing it fixes is urgent: the button on the Devices tab is what answers somebody who is watching, and
// this is what stops them ever having to press it.
const HEAL_EVERY_TICKS = 12;

// The sync half of the resident agent: run by resident.ts, which owns the pidfile, signals and autostart. This
// half must never process.exit() or touch autostart; it just returns when the last pairing is gone.
// One rejected token is a blip; REVOKED_POLLS in a row means the enrollment is gone. Returns whether the pairing
// was dropped, the caller's cue to stop serving it this tick.
const absorbRejectedPoll = async (
    mutagen: string,
    pairing: Pairing,
    rejectedPolls: Map<string, number>,
    repos: Map<string, readonly string[]>,
    sessionsPending: Set<string>,
    log: Log,
): Promise<boolean> => {
    const rejected = (rejectedPolls.get(pairing.sandboxId) ?? 0) + 1;
    rejectedPolls.set(pairing.sandboxId, rejected);
    if (rejected < REVOKED_POLLS) {
        return false;
    }
    log(`${pairing.sandboxId} rejected the sync token ${REVOKED_POLLS} polls in a row: this machine's enrollment was revoked.`);
    rejectedPolls.delete(pairing.sandboxId);
    repos.delete(pairing.sandboxId);
    sessionsPending.delete(pairingKey(pairing));
    // The orphan sweep terminates its file sync and forwards. Its ssh-config block is left in place (an unreached alias is
    // inert) until the next setup or uninstall regenerates the fragment.
    await removePairing(pairingKey(pairing));
    await retireOrphanSessions(mutagen, (await readState()).pairings, log);
    return true;
};

// An unreachable sandbox's outage clock, kept on disk: past an hour it holds the sandbox's file sync still (holds.ts),
// ending Mutagen's permanent reconnect and rescan load, until the first poll it answers clears the clock. Answers whether
// it holds now, so the git bridge below waits too. Before that, at ten minutes, its forwarded ports come off localhost
// (holds.ts): the reconcile of its first answer puts them back.
const absorbUnreachablePoll = async (mutagen: string, pairing: Pairing, unreachable: Map<string, Unreachable>, log: Log): Promise<boolean> => {
    const now = Date.now();
    // The first failure of a run sets the clock; every later one only records that a poll was spent, so the hour
    // below is wall-clock and survives the backoff stretching the gaps between them. (2026-10-05) The clock is kept on
    // disk too (`unreachableSince`), written once per outage: kept in memory alone, an agent restarted more often than
    // hourly started the hour over each time and never held a dead sandbox's sessions.
    const before = unreachable.get(pairing.sandboxId);
    const since = before?.since ?? pairing.unreachableSince ?? now;
    unreachable.set(pairing.sandboxId, { since, lastTried: now });
    if (pairing.unreachableSince === undefined) {
        await setUnreachableSince(pairing.sandboxId, since);
    }
    const mirrored = (pairing.mirroredPorts ?? []).length;
    if (shouldReleaseForwards(now - since, mirrored)) {
        await retirePairingMirror(mutagen, pairing.sandboxId);
        log(
            `  ${pairing.sandboxId}: unreachable for ${RELEASE_FORWARDS_MS / 60_000} minutes; took its ${plural(mirrored, "port")} off localhost. They come back when it answers again.`,
        );
    }
    const holds = now - since >= UNREACHABLE_HOLD_MS;
    if (holds && (before === undefined || before.lastTried - since < UNREACHABLE_HOLD_MS)) {
        log(`  ${pairing.sandboxId}: unreachable for an hour; its file sync holds still to stop permanent reconnect and scanning load, and carries on when it answers.`);
    }
    return holds;
};

/** Per-pairing tallies the failure handler reads and prunes, passed as one bag instead of positional maps. */
interface PairingTracking {
    readonly rejectedPolls: Map<string, number>;
    readonly unreachable: Map<string, Unreachable>;
    readonly repos: Map<string, readonly string[]>;
    // The sandboxes whose last answered poll advertised their git heads (`bridgeHeads`), whose bridge then never asks
    // over SSH; a pass whose poll failed leaves their bridge be until one answers again.
    readonly advertises: Set<string>;
    readonly sessionsPending: Set<string>;
    // The git bridge run in flight for each sandbox, if any (`startBridge`).
    readonly bridges: Map<string, BridgeRun>;
    // When each sandbox's poll last got an answer, and each pairing's cutover was first seen done (`holdSyncDuringSwaps`).
    readonly swaps: SwapWatch;
}

// A watcher's tallies before its first pass: nothing known of any pairing.
const freshTracking = (): PairingTracking => ({
    rejectedPolls: new Map(),
    unreachable: new Map(),
    repos: new Map(),
    advertises: new Set(),
    sessionsPending: new Set(),
    bridges: new Map(),
    swaps: { answeredAt: new Map(), settledFrom: new Map() },
});

// One sandbox's git bridge, running beside the passes: what ends it, and when it has.
interface BridgeRun {
    readonly stop: AbortController;
    readonly done: Promise<void>;
}

// What the bridge read of each local clone, kept for the life of the process (git-bridge.ts `LocalMemo`).
const localMemo = realLocalMemo();

/* THE GIT BRIDGE RUNS BESIDE THE PASS, NOT IN IT (2026-10-18). A fetch may now take as long as it keeps moving
   (git-bridge.ts), which for a big repository over a home connection is hours: awaited by the pass, it held every other
   pairing's ports, the reports and the heartbeat behind it, and the stall check below would have restarted the watcher
   under it. So each sandbox has at most one bridge run in flight, started by a pass and left be by the passes after it
   until it ends. It is stopped when its pairing pauses or goes, and with the watcher it belongs to. */
const startBridge = (tracking: PairingTracking, pairing: Pairing, tick: number, say: Log, advertised: readonly BridgeHead[] | undefined): void => {
    const id = pairing.sandboxId;
    // A sandbox that advertises its heads, whose poll this pass got no answer from: nothing new to follow, and asking
    // it over SSH instead would cost every repo the login the advertisement exists to spare.
    if (tracking.bridges.has(id) || (advertised === undefined && tracking.advertises.has(id))) {
        return;
    }
    const stop = new AbortController();
    const known = tick % REPO_LIST_EVERY_TICKS === 0 ? undefined : tracking.repos.get(id);
    const done = guard(say, `${id}: git bridge`, async () => {
        const listed = await runGitBridge(realBridgeExec, pairing, say, known, { signal: stop.signal, advertised, local: localMemo });
        if (listed === undefined) {
            tracking.repos.delete(id);
        } else {
            tracking.repos.set(id, listed);
        }
    }).then(() => {
        if (tracking.bridges.get(id)?.stop === stop) {
            tracking.bridges.delete(id);
        }
    });
    tracking.bridges.set(id, { stop, done });
};

// Ends one sandbox's bridge run, if it has one; its fetch is stopped and what it had received is cleared.
const stopBridge = (tracking: PairingTracking, sandboxId: string): void => {
    tracking.bridges.get(sandboxId)?.stop.abort();
    tracking.bridges.delete(sandboxId);
};

// Ends the bridge runs of sandboxes no pairing names any more (unpaired, retired, revoked), or all of them.
const stopBridges = (tracking: PairingTracking, pairings?: readonly Pairing[]): void => {
    for (const id of tracking.bridges.keys()) {
        if (pairings === undefined || !pairings.some((held) => held.sandboxId === id)) {
            stopBridge(tracking, id);
        }
    }
};

// What a failed pass does to the pairing: `drop` means gone, move to the next one; `paused` means file sync just
// stopped, so the git bridge below must not immediately undo it.
const absorbPairingFailure = async (
    error: unknown,
    mutagen: string,
    pairing: Pairing,
    tracking: PairingTracking,
    fate: FateSeams,
    log: Log,
): Promise<{ readonly drop: boolean; readonly paused: boolean }> => {
    // The edge's final word: the sandbox is marked gone (and held still) rather than counted as one more failed poll.
    if (error instanceof SandboxGoneError) {
        await sandboxSaidGone(fate, pairing.sandboxId, "edge");
        return { drop: true, paused: true };
    }
    if (error instanceof SyncAuthError) {
        const drop = await absorbRejectedPoll(mutagen, pairing, tracking.rejectedPolls, tracking.repos, tracking.sessionsPending, log);
        return { drop, paused: false };
    }
    return { drop: false, paused: await absorbUnreachablePoll(mutagen, pairing, tracking.unreachable, log) };
};

// The heal as ONE STEP of a pass, cadence included: the agent below is a list of things done to a pairing, and how often
// this one runs is this step's business rather than another branch in it.
const healPairing = async (mutagen: string, pairing: Pairing, tick: number, listing: PassListing, log: Log): Promise<void> => {
    if (tick % HEAL_EVERY_TICKS !== 0) {
        return;
    }
    await guard(log, `${pairingKey(pairing)}: clearing derived residue`, async () => void (await healDerivedConflicts(mutagen, pairing, log, false, listing)));
};

// Which setup of a pairing this is. Every `setup` mints a fresh sync token, so a pairing set up again (another folder,
// a takeover, a re-pair after an unpair) reads as new here and is prepared again; one that is merely re-read does not.
// So does a project whose direction was switched (`sync direction`): the mode is what its session is recreated for.
// So does a docker pairing moved onto ssh (gone-watch.ts `checkContainers`), whose session is made again over the other
// transport.
const setupOf = (pairing: Pairing): string =>
    [pairingKey(pairing), pairing.localDir ?? "", pairing.syncToken ?? "", syncMode(pairing), pairingTransport(pairing)].join("\n");

// The pairings this pass has to prepare: every setup the watcher has not seen. Pure, so "each setup exactly once" is a
// rule with a test rather than a branch in the loop.
export const unpreparedSetups = (pairings: readonly Pairing[], prepared: ReadonlySet<string>): Pairing[] =>
    pairings.filter((held) => !prepared.has(setupOf(held)));

export const markPrepared = (prepared: Set<string>, pairing: Pairing): void => void prepared.add(setupOf(pairing));

// One pairing's sessions brought to this build's rules. Whatever did not get there (a create that failed, or a
// replacement put off until the sandbox answers or its conflicts settle) is pending, and retried on the cadence below.
const prepareSession = async (
    mutagen: string,
    pairing: Pairing,
    pending: Set<string>,
    relabels: RelabelBudget,
    say: Log,
    listing?: PassListing,
): Promise<boolean> => {
    let converged = false;
    await guard(say, `${pairingKey(pairing)}: preparing its file sync`, async () => {
        converged = await ensureSyncSession(mutagen, pairing, say, syncHeld(pairing, Date.now()), relabels, listing);
    });
    if (converged) {
        pending.delete(pairingKey(pairing));
    } else {
        pending.add(pairingKey(pairing));
    }
    return converged;
};

// A pairing held still because its sandbox stopped answering for an hour (holds.ts). Paused sessions do nothing, so
// bringing them to new rules can wait: a replacement dials the sandbox first, once per session, and against one that
// has been gone for an hour each dial can run to the tunnel's ten-second timeout. A dogfooding PC had 6 of its 8
// pairings in this state: twelve such dials at every agent start, before mirroring or reporting began. Only while its
// sessions exist, since a pairing that has none is not syncing anything and nothing else would create them.
// (2026-10-05) So is a pairing whose sandbox is gone, or whose container is away (config.ts `containerAway`): nothing
// is made or replaced for a sandbox that is not there. A listing that did not
// answer counts as sessions held, the side that makes nothing.
const dormant = async (mutagen: string, pairing: Pairing, listing?: PassListing): Promise<boolean> =>
    pairing.goneSince !== undefined ||
    pairing.containerAway !== undefined ||
    (syncHolds(pairing, Date.now()).includes("unreachable") &&
        ((await existingSyncSessions(mutagen, syncSessionNames(pairing), listing)) ?? [undefined]).length > 0);

// Every pairing this watcher has not prepared yet. At startup that is all of them, which is where an upgraded agent's
// inherited sessions pick up the new rules, since Mutagen bakes them in at creation. After that it is each pairing a
// `setup` adds or sets up again while the watcher runs. Per pairing, so one dead sandbox costs only itself; a dormant
// one is left pending for the cadence below.
// THE WATCHER IS THE ONLY THING THAT CREATES SESSIONS. `setup` used to create them too, at the same moment the agent it
// had just started was preparing the same pairing, so each create found no session and both went ahead: one name came
// to hold two identical sessions over the same folder, each flagging the other's writes as conflicts.
// (2026-10-05) A docker pairing's container is asked after first (gone-watch.ts `checkContainers`): the transport was
// decided at setup and never asked again, so a session was made, or kept, through a container that was gone.
const prepareSessions = async (
    mutagen: string,
    pairings: readonly Pairing[],
    prepared: Set<string>,
    pending: Set<string>,
    passes: Pick<PassContext, "fate" | "relabels" | "tracking">,
    say: Log,
    listing?: PassListing,
): Promise<void> => {
    const unprepared = unpreparedSetups(pairings, prepared);
    if (unprepared.length === 0) {
        return;
    }
    const docker = unprepared.filter((pairing) => pairingTransport(pairing) === "docker");
    if (docker.length > 0) {
        await guard(
            say,
            "asking after the containers docker pairings reach",
            async () => await checkContainers(passes.fate, docker, answeringOf(passes.tracking)),
        );
    }
    for (const pairing of unprepared) {
        markPrepared(prepared, pairing);
        if (await dormant(mutagen, pairing, listing)) {
            pending.add(pairingKey(pairing));
            continue;
        }
        await prepareSession(mutagen, pairing, pending, passes.relabels, say, listing);
    }
};

// Whether a sandbox's own poll is answering, as this watcher has seen it.
const answeringOf =
    (tracking: Pick<PairingTracking, "unreachable">) =>
    (sandboxId: string): boolean =>
        !tracking.unreachable.has(sandboxId);

// The same work on a cadence, for the pairings whose file sync has not reached this build's rules: asleep,
// mid-rebuild, behind a transport that was not yet open, or holding conflicts a replacement has to wait out. A dormant
// one waits until its sandbox answers again and the pause is lifted. The common case is an empty set and no work.
const retryPendingSessions = async (
    mutagen: string,
    pairings: readonly Pairing[],
    sessionsPending: Set<string>,
    tick: number,
    relabels: RelabelBudget,
    say: Log,
    listing?: PassListing,
): Promise<void> => {
    if (sessionsPending.size === 0 || tick % SESSION_RETRY_EVERY_TICKS !== 0) {
        return;
    }
    for (const pairing of pairings) {
        if (!sessionsPending.has(pairingKey(pairing)) || (await dormant(mutagen, pairing, listing))) {
            continue;
        }
        if (await prepareSession(mutagen, pairing, sessionsPending, relabels, say, listing)) {
            say(`  ${pairingKey(pairing)}: file sync is running on this build's rules`);
        }
    }
};

// What the watcher keeps in memory about each sandbox for its swap hold (holds.ts `holdsSync`): when its poll last got
// an answer, and when its cutover was first seen done. Lost with a restart, which only means one more poll before the
// hold lets go: the cutover is seen done afresh, and the next answer counts.
export interface SwapWatch {
    readonly answeredAt: Map<string, number>;
    readonly settledFrom: Map<string, number>;
}

// File sync held still for every pairing whose sandbox ic is swapping on this machine (holds.ts `holdsSync`): the swap's fact
// written as it begins and cleared once the new version has answered, so a restarted agent, and a pass after ic let the
// swap's record go, read the swap off the pairing.
// Answers the pairings held this pass, whose git bridge and heal wait too: both would read a sandbox mid-swap.
export const holdSyncDuringSwaps = async (
    pairings: readonly Pairing[],
    unreachable: ReadonlyMap<string, Unreachable>,
    watch: SwapWatch,
    say: Log,
    read: () => Promise<readonly SwapRecord[]> = readSwaps,
    record: (key: string, since: number | undefined) => Promise<void> = setSwapSince,
): Promise<ReadonlySet<string>> => {
    const records = await read();
    const now = Date.now();
    const held = new Set<string>();
    for (const pairing of pairings) {
        const swap = recordOf(pairing, records);
        const key = pairingKey(pairing);
        // Kept as long as ic's record or the pairing names the swap: dropped at a release while a probation record stands,
        // the next pass would see the cutover "done" afresh and hold again until another answer, every pass for a day.
        const swapping = swap?.phase !== undefined || pairing.swapSince !== undefined;
        const settledFrom = swapping ? settledFromStep(swap, watch.settledFrom.get(key), now) : undefined;
        if (settledFrom === undefined) {
            watch.settledFrom.delete(key);
        } else {
            watch.settledFrom.set(key, settledFrom);
        }
        const holds = holdsSync(swap, pairing.swapSince, now, {
            settledFrom,
            answeredAt: watch.answeredAt.get(pairing.sandboxId),
            silentSince: unreachable.get(pairing.sandboxId)?.since,
        });
        if (holds) {
            held.add(pairing.sandboxId);
        }
        const began = swapBegan(swap, pairing.swapSince, now);
        const step = swapStep(pairing, holds, began);
        if (step !== undefined) {
            // state is a single file; serial keeps the writes ordered
            await record(key, step === "began" ? began : undefined);
            say(
                step === "began"
                    ? `  ${key}: its sandbox is being swapped on this machine; file sync holds still until the new version answers.`
                    : `  ${key}: its sandbox's swap is done and the new version answered; file sync carries on.`,
            );
        }
    }
    return held;
};

/** Everything one pairing's pass needs that is the same for all of them, so the pass itself takes three arguments. */
interface PassContext {
    readonly mutagen: string;
    readonly tick: number;
    // Ports this tick's earlier pairings already took, added to as this one takes its own.
    readonly claimedBy: Map<number, string>;
    // Whose forward every port is: each pairing's record as the tick began, replaced by its pass once that has run
    // (`recordedForwards`, `handOver`). It only names a holder in a skip; `claimedBy` alone decides.
    readonly holding: Map<number, string>;
    readonly tracking: PairingTracking;
    readonly bases: DaemonBases;
    // Pairings whose sandbox is mid-swap on this machine, held still this pass.
    readonly swapHeld: ReadonlySet<string>;
    // Pairings (by key) paused because the drive holding their folder is short of room (low-disk.ts).
    readonly diskHeld: ReadonlySet<string>;
    // What this machine's Docker publishes, and when each port a pass found busy was first seen free again.
    readonly holders: HolderMemory;
    // How a sandbox's fate is acted on (gone-watch.ts), and how many legacy sessions this pass may relabel.
    readonly fate: FateSeams;
    readonly relabels: RelabelBudget;
    readonly syncListing: PassListing;
    readonly forwardListing: PassForwardListing;
    // Says this watcher is still moving, for its own stall check (`watchGeneration`).
    readonly progress: (step: string) => void;
    readonly say: Log;
}

// One pairing's whole pass: poll and reconcile its ports, sweep what it strands, heal, bridge. Lifted out of the agent
// so the agent stays a list of what a tick does, rather than one function in which every branch is one pairing's
// business.
const runPairingPass = async (context: PassContext, pairing: Pairing, base: string, prefetched?: Promise<WorkspaceListing>): Promise<void> => {
    const { mutagen, tick, claimedBy, holding, tracking, bases, swapHeld, fate, syncListing, forwardListing, say } = context;
    const { rejectedPolls, unreachable } = tracking;
    const swapping = swapHeld.has(pairing.sandboxId);
    const short = context.diskHeld.has(pairingKey(pairing));
    let heldThisPass = false;
    let advertised: readonly BridgeHead[] | undefined;
    try {
        const { mirrored, bridgeHeads } = await servePairing(context, pairing, base, prefetched);
        advertised = bridgeHeads;
        if (bridgeHeads === undefined) {
            tracking.advertises.delete(pairing.sandboxId); // an older sandbox, or one rolled back to before the field
        } else {
            tracking.advertises.add(pairing.sandboxId);
        }
        rejectedPolls.delete(pairing.sandboxId);
        unreachable.delete(pairing.sandboxId);
        tracking.swaps.answeredAt.set(pairing.sandboxId, Date.now());
        // It answered: whatever said it was gone is withdrawn, and the outage clock on disk stops. So is a pause the mark
        // left behind because Mutagen did not take its resume the first time.
        if (pairing.goneSince !== undefined) {
            await sandboxAnswered(fate, pairing.sandboxId);
        }
        // So does the hold that outage put on its file sync, which is read off this clock (holds.ts).
        if (pairing.unreachableSince !== undefined) {
            await setUnreachableSince(pairing.sandboxId, undefined);
        }
        for (const port of mirrored) {
            claimedBy.set(port.port, pairing.sandboxId);
        }
        handOver(holding, pairing.sandboxId, mirrored);
        // Only on a pass that reconciled, and with the list that pass produced: against a stale record this would
        // take down live forwards rather than stranded ones.
        if (tick % STRANDED_SWEEP_EVERY_TICKS === 0) {
            await sweepStrandedForwards(mutagen, pairing.sandboxId, mirrored, say, forwardListing);
        }
    } catch (error) {
        // Reports that this pass's resolved base failed, which daemon-base.ts can't detect itself; matters only for a
        // loopback base, so the next tick falls back to the public URL instead of the pairing just failing.
        bases.failed(pairing.sandboxId);
        const outcome = await absorbPairingFailure(error, mutagen, pairing, tracking, fate, say);
        if (outcome.drop) {
            return;
        }
        heldThisPass = outcome.paused;
        // A transient tunnel blip must not kill the agent, log and try again next tick.
        say(`  ${pairingKey(pairing)}: reconcile skipped: ${errorMessage(error)}`);
    }
    // A held pairing still gets the probe above but skips the SSH-heavy git bridge below: held for anything but the outage
    // as the pass began, held by this pass's outage (which the answer above clears), mid-swap or short of room. A bridge
    // run already in flight for one of them is stopped with it.
    if (syncHeld({ ...pairing, unreachableSince: undefined }, Date.now()) || heldThisPass || swapping || short) {
        stopBridge(tracking, pairing.sandboxId);
        return;
    }
    // Before the bridge, and guarded like it: a conflict standing here blocks the very deletions the bridge's
    // fast-forward has already recorded in the local index, so the two disagree until this clears.
    await healPairing(mutagen, pairing, tick, syncListing, say);
    // The bridge has its own catch inside: it rides ssh, while the ports read above rides https (which 502s through
    // Cloudflare often enough), so one must not cost the other a whole pass.
    startBridge(tracking, pairing, tick, say, advertised);
};

// What a pass does about a polling pairing whose sandbox was said to be gone (gone.ts `goneStep`): nothing until its
// hour is up, a poll when it is (the pass itself, which clears the mark if the sandbox answers), and past the trash
// window the retirement. Answers whether this pass polls as usual ("pass"), polls whatever the backoff says ("ask"), or
// does nothing more ("skip").
const passGone = async (context: PassContext, pairing: Pairing): Promise<"pass" | "ask" | "skip"> => {
    const now = Date.now();
    const step = goneStep(pairing, now);
    if (step === undefined) {
        return "pass";
    }
    // The hour is counted from the asking, whatever the answer: a recheck that met an outage instead of a verdict is
    // not asked again every tick.
    if (step === "recheck") {
        await setSandboxGone(pairing.sandboxId, { since: pairing.goneSince ?? now, checkedAt: now, by: pairing.goneBy ?? "edge" });
        return "ask";
    }
    if (step === "retire") {
        const { mutagen, tracking, say } = context;
        await guard(say, `${pairing.sandboxId}: retiring its pairing`, async () => {
            // The day it went gone, as a UTC date: the same bucket gone-watch.ts names when it schedules the retirement.
            await retireSandbox(pairing.sandboxId, say, `gone since ${new Date(pairing.goneSince ?? Date.now()).toISOString().slice(0, 10)}`, {
                mutagen,
            });
        });
        tracking.unreachable.delete(pairing.sandboxId);
        tracking.rejectedPolls.delete(pairing.sandboxId);
        tracking.repos.delete(pairing.sandboxId);
        tracking.sessionsPending.delete(pairingKey(pairing));
    }
    return "skip";
};

// What a pass does for a sandbox asleep on this computer instead of polling it: its outage clock runs as a failed poll's
// would (the forwards' ten minutes and the hold's hour), with nothing said that its sleep has not, and no bridge runs.
const restAsleep = async (context: PassContext, pairings: readonly Pairing[]): Promise<void> => {
    for (const pairing of pairings) {
        stopBridge(context.tracking, pairing.sandboxId);
        // one sandbox at a time, as every pass here
        await absorbUnreachablePoll(context.mutagen, pairing, context.tracking.unreachable, context.say);
    }
};

// Every pairing's pass for one tick: HTTP `/ports` reads are prefetched concurrently so one slow/unreachable remote
// sandbox does not stall all later pairings, while port reconciliation runs strictly in pairing order so first-paired
// still wins every contested port.
const runPasses = async (context: PassContext, dialed: readonly Dialed<Pairing>[], live: () => boolean): Promise<void> => {
    const due: Dialed<Pairing>[] = [];
    for (const item of dialed) {
        if (!live()) {
            return;
        }
        // A sandbox said to be gone is asked again only hourly, and retired past the trash window.
        const gone = await passGone(context, item.pairing);
        if (gone === "skip") {
            continue;
        }
        // A pairing that has been failing for a while is not polled every tick (pollBackoffMs). The record is kept
        // rather than cleared, so the hour that auto-pauses file sync still runs on wall-clock while it waits.
        if (gone === "pass" && !pollDue(context.tracking.unreachable.get(item.pairing.sandboxId), Date.now())) {
            continue;
        }
        due.push(item);
    }
    const prefetched = new Map<string, Promise<WorkspaceListing>>();
    if (due.length > 1) {
        for (const { pairing, base } of due) {
            if (pairing.syncToken !== undefined) {
                const promise = fetchWorkspaceListing(base, pairing.syncToken);
                // Prevent unhandled rejection if an earlier pairing aborts or stops the pass before this one awaits it.
                promise.catch(() => undefined);
                prefetched.set(pairingKey(pairing), promise);
            }
        }
    }
    for (const { pairing, base } of due) {
        if (!live()) {
            return;
        }
        // One sandbox at a time keeps port priority and tunnel state ordered.
        await runPairingPass(context, pairing, base, prefetched.get(pairingKey(pairing)));
        context.progress(`${pairingKey(pairing)}'s pass`);
    }
};

// (2026-10-05) How often the standing sweeps run, in ticks of POLL_MS: Mutagen sessions no pairing claims (once a
// minute, where it ran only at the watcher's start, a setup and a revocation), and the containers docker pairings reach.
const ORPHAN_SWEEP_EVERY_TICKS = 12;
const CONTAINER_CHECK_EVERY_TICKS = 12;
// And this machine's ic, asked whether the sandboxes kept here still exist: an ic listing costs a `docker ps` and an
// inspect of every container, so every ten minutes, and only on a machine that keeps one of its pairings' sandboxes.
const KEPT_HERE_CHECK_EVERY_TICKS = 120;

// The sandboxes whose daemon this pass reached on this machine's loopback: kept here, whatever ic has said so far.
const reachedLocally = (dialed: readonly Dialed<Pairing>[]): ReadonlySet<string> =>
    new Set(
        dialed.flatMap(({ pairing, base }) => {
            const candidates = candidateBases(pairing.sandboxUrl);
            return candidates.length > 1 && candidates[0] === base ? [pairing.sandboxId] : [];
        }),
    );

// The standing sweeps of one pass, each on its own cadence and each against the state as it stands after the pass:
// Mutagen sessions no pairing claims, the containers docker pairings reach, and this machine's ic.
const standingSweeps = async (
    context: Pick<PassContext, "mutagen" | "tick" | "tracking" | "fate" | "syncListing" | "forwardListing" | "say">,
    dialed: readonly Dialed<Pairing>[],
): Promise<void> => {
    const { mutagen, tick, tracking, fate, syncListing, forwardListing, say } = context;
    const doOrphans = tick > 0 && tick % ORPHAN_SWEEP_EVERY_TICKS === 0;
    const doContainers = tick % CONTAINER_CHECK_EVERY_TICKS === 0;
    const doKeptHere = tick % KEPT_HERE_CHECK_EVERY_TICKS === 0;
    if (!doOrphans && !doContainers && !doKeptHere) {
        return;
    }
    const pairings = (await readState()).pairings;
    if (doOrphans) {
        await guard(
            say,
            "retiring orphaned sessions",
            async () => await retireOrphanSessions(mutagen, pairings, say, undefined, { syncListing, forwardListing: forwardListing.read }),
        );
    }
    if (doContainers) {
        await guard(
            say,
            "asking after the containers docker pairings reach",
            async () => await checkContainers(fate, pairings, answeringOf(tracking)),
        );
    }
    if (doKeptHere) {
        await guard(
            say,
            "asking this machine's ic which sandboxes it keeps",
            async () => await checkKeptHere(fate, (await readState()).pairings, reachedLocally(dialed), answeringOf(tracking)),
        );
    }
};

/* A WATCHER THAT STOPPED MOVING IS RESTARTED, NOT ONLY REPORTED (2026-10-05). The heartbeat this loop stamps was only
   ever reported: an await that never settled (a child with no bound, a socket nothing closed) left
   the process up, the pidfile claimed, mirroring, the git bridge and file sync stopped, and `status` saying "stalled"
   to nobody. Every child call is bounded now, and on top of that the loop marks its progress at every step; a loop with
   no progress for WATCHER_STALL_MS is abandoned (its signal aborts: it stops at the next step it marks, whenever its
   stuck await returns, and its tunnel pool binds nothing more), its tunnels are released, it says so in one line, and
   a fresh loop takes over with fresh memory. WATCHER_STALL_MS is the contract's, which reads a stamp as stalled only
   once this restart is overdue. The agent's hang watchdog (watchdog.ts) is for an event loop that cannot run at all. */
const STALL_CHECK_MS = 30_000;

// Whether a loop last seen moving at `progress` counts as stuck. Longer than any one bounded step (a create is five
// minutes; the git bridge's fetch, which may run for hours, runs beside the pass), so only a step that will never end trips it.
const watcherStalled = (progress: number, now: number): boolean => now - progress >= WATCHER_STALL_MS;

/** One run of the loop, and how its stall check reads it. */
interface Generation {
    // Aborts when the run is abandoned for a stall.
    readonly signal: AbortSignal;
    progress: number;
    step: string;
    stopTransports: (() => Promise<void>) | undefined;
}

export const runMirrorWatch = async (log: Log): Promise<void> => {
    for (;;) {
        // one loop at a time; a stalled one is replaced, never joined
        if ((await watchGeneration(log)) === "done") {
            // Nothing paired any more: no loop is owed, so no stamp is left to read as one that stopped (heartbeat.ts).
            await stopHeartbeat();
            return;
        }
    }
};

// One loop under its stall check: "done" when the loop ended by itself (nothing left paired), "stalled" when it was
// abandoned. A loop that throws throws through, as it always did, for the resident agent's retry ladder.
const watchGeneration = async (log: Log): Promise<"done" | "stalled"> => {
    const abandon = new AbortController();
    const generation: Generation = { signal: abandon.signal, progress: Date.now(), step: "starting", stopTransports: undefined };
    const loop = watchLoop(log, generation);
    let timer: NodeJS.Timeout | undefined;
    const stall = new Promise<"stalled">((resolve) => {
        // allow(product-polling): a stall watchdog over the watcher's own loop: a step that hangs raises no event
        timer = setInterval(() => {
            if (watcherStalled(generation.progress, Date.now())) {
                resolve("stalled");
            }
        }, STALL_CHECK_MS);
    });
    try {
        const outcome = await Promise.race([loop.then(() => "done" as const), stall]);
        if (outcome === "stalled") {
            // Whatever the abandoned loop does when its stuck step returns is its own; it stops at its next check.
            // the abandoned loop was aborted on purpose, and the restart below is logged in its place.
            loop.catch(() => undefined);
            log(
                `sync watcher: no progress for ${WATCHER_STALL_MS / 60_000} minutes (it was at: ${generation.step}); restarting it. Its heartbeat had gone stale, which \`intentic-machine status\` reports.`,
            );
        }
        return outcome;
    } finally {
        clearInterval(timer);
        // However the run ended, a loop that threw included: its follows and bridge fetches end on the signal, and its
        // listeners free their ports, which the run that replaces it binds.
        abandon.abort();
        await generation
            .stopTransports?.()
            .catch((error: unknown) => log(`sync watcher: could not stop the ended watcher's tunnels (${errorMessage(error)})`));
    }
};

/** What one run of the loop holds for its lifetime, built once by `startWatch` and read by every `watchTick`. */
interface Watch {
    readonly log: Log;
    readonly say: Log;
    readonly mutagen: string;
    readonly live: () => boolean;
    readonly progress: (step: string) => void;
    readonly tunnels: ReturnType<typeof createTunnelPool>;
    readonly bases: DaemonBases;
    readonly tracking: PairingTracking;
    readonly sessionsPrepared: Set<string>;
    readonly reportUnsupported: Set<string>;
    readonly fate: FateSeams;
    readonly holders: HolderMemory;
    // Each syncing sandbox's change signal, followed beside the passes (changes/change-follow.ts).
    readonly changes: ChangeFollow;
    // The ssh config fragment as last written, so a tick writes it again only when its pairings' transports changed.
    sshConfig: string;
    // The sandboxes the last pass took for asleep on this computer (asleep.ts), so a sleep and a waking are each said once.
    readonly asleep: Set<string>;
    // The holds Mutagen last agreed with, so a pass asks it again only once they move or a report is due (holds.ts).
    readonly held: HoldMemory;
}

const watchLoop = async (log: Log, generation: Generation): Promise<void> => {
    const watch = await startWatch(log, generation);
    if (watch === undefined) {
        return;
    }
    const waker = createWatcherWaker();
    try {
        // allow(product-polling): a sandbox's daemon pushes no change to its ports (GET /ports is the only way to learn of
        // a new dev server); POLL_MS apart, backed off per pairing while unreachable (pollBackoffMs), skipped while asleep,
        // and ended early by `wakeWatcher`; file changes already come pushed (sync-changes.ts)
        for (let tick = 0; watch.live(); tick += 1) {
            // the tick loop itself, serial by definition
            if ((await watchTick(watch, tick)) === "stop") {
                return;
            }
            // ditto
            await waker.sleepUnlessWoken(POLL_MS, generation.signal);
        }
    } finally {
        waker.close();
    }
};

// Everything a run holds for its lifetime, and its first preparation; undefined when nothing is paired at all.
const startWatch = async (log: Log, generation: Generation): Promise<Watch | undefined> => {
    const mutagen = await ensureMutagen();
    // Everything below runs every POLL_MS for the life of the machine, so everything below says what it has to say
    // through the quiet rule (repeats.ts) rather than once per tick per pairing.
    const say = quieted(log);
    sayDaemonEventsTo(say);
    await guard(say, "moving off Mutagen's shared data directory", async () => await moveOffSharedMutagen(mutagen, say));
    // (2026-10-21) The pairings of the folders that attached to one sandbox per computer, and that sandbox's own, retired
    // once (config.ts `retireLegacyPairings`): no read keeps them, and the orphan sweep below ends their sessions.
    let retired = 0;
    await guard(say, "retiring the pairings of this computer's old sandbox for folders", async () => {
        retired = (await retireLegacyPairings(log)).length;
    });
    // Nothing paired is terminal, logged once, not spammed every tick for the life of the session.
    const initial = await readState();
    if (initial.pairings.length === 0) {
        // What the retired pairings left running still goes when nothing else is paired: the sweep below never runs then.
        if (retired > 0 && (await startMutagenDaemon(mutagen))) {
            await guard(say, "retiring orphaned sessions", async () => await retireOrphanSessions(mutagen, [], say));
        }
        log("no sandboxes are paired: nothing to mirror. Set it up from Devices in a sandbox.");
        return undefined;
    }
    // The one place a sign-in, a reboot or a crash of the daemon is answered from: no other call starts it
    // (mutagen-env.ts), and a listing that finds it down later in this run starts it again (mutagen.ts recoverDaemon).
    if (!(await startMutagenDaemon(mutagen))) {
        say("Mutagen's daemon did not start; trying again as the watcher asks after its sessions.");
    }
    // This process puts the sandbox's sshd on loopback (tunnel.ts) before any session needs it; reconciled again
    // every tick so a pairing added or dropped mid-run gains or loses its transport without a restart.
    // Regenerated here, not only by setup/uninstall, so an upgraded binary's dialing rules reach an old pairing
    // without a fresh browser token. Idempotent and cheap when already correct. Written again whenever the pairings it
    // is made of change their transport (a docker pairing moved onto ssh, a pairing retired).
    const sshConfig = pairingSshConfig(initial.pairings);
    await guard(say, "refreshing the ssh configuration", async () => await writeManagedSshConfig(sshConfig));
    // Where each pairing's daemon is dialled, held for the watcher's lifetime (daemon-base.ts owns the policy) and
    // cached per sandbox, so most ticks cost only a map lookup. A stream the loopback daemon would not open marks that
    // verdict stale (tunnel.ts), so the next pass probes it again.
    const bases = createDaemonBases(say);
    const tunnels = createTunnelPool(say, generation.signal, (sandboxId) => bases.failed(sandboxId));
    generation.stopTransports = tunnels.stopAll;
    await guard(
        say,
        "opening the sync transports",
        async () => await tunnels.reconcile(tunnelTargets(await dialedPairings(initial.pairings, bases))),
    );
    // Per-sandbox state keyed by sandbox id, and the sessions still owed by pairing key; entries come and go with them.
    const tracking = freshTracking();
    // An abandoned run's bridge fetches end with it: the run that replaces it starts its own.
    generation.signal.addEventListener("abort", () => stopBridges(tracking), { once: true });
    // Sandboxes with no machine-report route, retired from reporting for this watcher's lifetime.
    const reportUnsupported = new Set<string>();
    const fate: FateSeams = { releaseForwards: async (sandboxId) => await retirePairingMirror(mutagen, sandboxId), say };
    // This run's pulse, stamped as it moves (heartbeat.ts); an abandoned run marks no step, so it stamps nothing either.
    const heartbeat = createHeartbeat();
    const watch: Watch = {
        log,
        say,
        mutagen,
        live: () => !generation.signal.aborted,
        // An abandoned run stops at the next step it marks, rather than running the rest of its pass beside the run
        // that replaced it; its loop's rejection is dropped by the stall check, which already said why.
        progress: (step) => {
            generation.signal.throwIfAborted();
            generation.progress = Date.now();
            generation.step = step;
            heartbeat.moved();
        },
        tunnels,
        bases,
        tracking,
        sessionsPrepared: new Set(),
        reportUnsupported,
        fate,
        // What the bind probe cannot see, kept for the watcher's lifetime: Docker's answer, cached, and the grace each
        // port a pass found busy is serving. Only the busy rows reach the disk, so a restart starts every grace over.
        holders: { dockerPorts: publishedPortsReader(say), freeSince: new Map() },
        changes: createChangeFollow(mutagen, tracking.sessionsPending, say, generation.signal),
        sshConfig,
        asleep: new Set(),
        held: { agreed: undefined },
    };
    const startListing = passListing(() => readAllSessions(mutagen));
    await prepareSessions(
        mutagen,
        initial.pairings,
        watch.sessionsPrepared,
        tracking.sessionsPending,
        { fate, relabels: relabelBudget(1), tracking },
        say,
        startListing,
    );
    await guard(say, "retiring orphaned sessions", async () => await retireOrphanSessions(mutagen, initial.pairings, say, undefined, { syncListing: startListing }));
    log(`sync started; polling ${plural(initial.pairings.length, "paired sandbox")} every ${POLL_MS / 1000}s`);
    return watch;
};

// After every rule of a pass has kept its fact: Mutagen made to agree with what holds each pairing (holds.ts), before the
// report reads it, both off one `sync list` unless the holds changed what it says (mutagen.ts PassListing). The report
// runs after the pairings: servePairing just persisted this tick's ports, and the report re-reads that state, so
// reporting last reports this tick, not the previous one.
const holdThenReport = async (watch: Watch, dialed: readonly Dialed<Pairing>[], tick: number, listing: PassListing): Promise<void> => {
    const { mutagen, say } = watch;
    const due = tick % REPORT_EVERY_TICKS === 0;
    await guard(say, "holding file sync still where something holds it", async () => await holdWhenMoved(mutagen, (await readState()).pairings, say, watch.held, { due, listing }));
    watch.progress("holding file sync");
    if (due) {
        await guard(say, "posting this machine's reports", async () => await postReports(dialed, mutagen, watch.reportUnsupported, watch.fate, listing));
    }
};

// Where this pass dials each pairing, cached, so a tick pays for a probe only when the answer could have moved; and the
// sandboxes asleep on this computer, which it asks nothing (asleep.ts). One that just woke is polled at once, on a fresh
// ladder, while the outage on disk keeps holding its file sync until it answers.
const dialThisPass = async (watch: Watch, pairings: readonly Pairing[]): Promise<{ readonly dialed: readonly Dialed<Pairing>[]; readonly asleep: ReadonlySet<string> }> => {
    const asleep = asleepSandboxes(pairings);
    for (const sandboxId of noteSleeps(watch.asleep, asleep, pairings, watch.say)) {
        watch.tracking.unreachable.set(sandboxId, { since: Date.now(), lastTried: 0 });
    }
    return { asleep, dialed: await dialedPairings(pairings.filter((pairing) => !asleep.has(pairing.sandboxId)), watch.bases) };
};

// One tick: "stop" when nothing is paired any more (or this run was abandoned), "next" otherwise.
const watchTick = async (watch: Watch, tick: number): Promise<"next" | "stop"> => {
    const { mutagen, say, tracking, fate, progress } = watch;
    progress("the start of a pass");
    // Re-read every tick so a concurrent setup/uninstall takes effect without restarting the watcher.
    const state = await readState().catch((error: unknown) => {
        say(`  tick skipped: the sync state didn't read (${errorMessage(error)})`);
        return undefined;
    });
    // Unparseable state (setup caught mid-write): wait and retry rather than spin; heartbeat stays where it was.
    if (state === undefined) {
        return "next";
    }
    if (state.pairings.length === 0) {
        // Nothing left to sync: stops this half for good rather than polling empty forever. A pairing revoked mid-loop
        // lands here next tick.
        stopBridges(tracking);
        watch.changes.stopAll();
        await watch.tunnels.stopAll();
        watch.log("no sandboxes are paired any more: sync stopping. Set it up again from Devices in a sandbox.");
        return "stop";
    }
    const wantedConfig = pairingSshConfig(state.pairings);
    if (wantedConfig !== watch.sshConfig) {
        await guard(say, "refreshing the ssh configuration", async () => await writeManagedSshConfig(wantedConfig));
        watch.sshConfig = wantedConfig;
    }
    // Where this pass dials each pairing, decided once and shared by the transport reconcile, ports poll, and report
    // below, and which it leaves be, asleep on this computer.
    const { dialed, asleep } = await dialThisPass(watch, state.pairings);
    watch.changes.update(dialed);
    // Runs before the port reconcile and git bridge, both of which ride this transport; a newly added pairing needs
    // its listener up first, and a moved base gets rebound here too.
    await guard(say, "reconciling the sync transports", async () => await watch.tunnels.reconcile(tunnelTargets(dialed)));
    progress("the sync transports");
    // Check Mutagen's agent bundle once a minute (and on startup) instead of running sync existsSync on every 5s tick.
    if (tick % ORPHAN_SWEEP_EVERY_TICKS === 0) {
        void guard(say, "restoring Mutagen's agent bundle", async () => await repairAgentBundle(mutagen));
        // Prune tracking entries for sandboxes that are no longer paired.
        const activeIds = new Set(state.pairings.map((pairing) => pairing.sandboxId));
        const activeKeys = new Set(state.pairings.map(pairingKey));
        for (const id of tracking.unreachable.keys()) {
            if (!activeIds.has(id)) {
                tracking.unreachable.delete(id);
            }
        }
        for (const id of tracking.rejectedPolls.keys()) {
            if (!activeIds.has(id)) {
                tracking.rejectedPolls.delete(id);
            }
        }
        for (const id of tracking.repos.keys()) {
            if (!activeIds.has(id)) {
                tracking.repos.delete(id);
            }
        }
        for (const id of tracking.swaps.answeredAt.keys()) {
            if (!activeIds.has(id)) {
                tracking.swaps.answeredAt.delete(id);
            }
        }
        for (const id of tracking.advertises) {
            if (!activeIds.has(id)) {
                tracking.advertises.delete(id);
            }
        }
        for (const id of watch.reportUnsupported) {
            if (!activeIds.has(id)) {
                watch.reportUnsupported.delete(id);
            }
        }
        for (const id of watch.holders.freeSince.keys()) {
            if (!activeIds.has(id)) {
                watch.holders.freeSince.delete(id);
            }
        }
        for (const key of tracking.sessionsPending) {
            if (!activeKeys.has(key)) {
                tracking.sessionsPending.delete(key);
            }
        }
    }
    // One lazy Mutagen sync listing and one lazy forward listing shared across every step of this tick.
    const syncListing = passListing(() => readAllSessions(mutagen));
    const forwardListing = passForwardListing(mutagen);
    // One legacy session relabelled per pass at most (mutagen.ts RelabelBudget).
    const relabels = relabelBudget(1);
    // After the transport reconcile above, which is what a new pairing's sessions ride, and what a session that
    // failed to create was usually waiting on.
    await prepareSessions(
        mutagen,
        state.pairings,
        watch.sessionsPrepared,
        tracking.sessionsPending,
        { fate, relabels, tracking },
        say,
        syncListing,
    );
    await retryPendingSessions(mutagen, state.pairings, tracking.sessionsPending, tick, relabels, say, syncListing);
    progress("preparing file sync");
    if (!watch.live()) {
        return "stop";
    }
    let swapHeld: ReadonlySet<string> = new Set();
    await guard(say, "holding file sync still during swaps", async () => {
        swapHeld = await holdSyncDuringSwaps(state.pairings, tracking.unreachable, tracking.swaps, say);
    });
    let diskHeld: ReadonlySet<string> = new Set();
    await guard(say, "measuring the drives synced folders are on", async () => {
        diskHeld = await guardDisks(state.pairings, say);
    });
    stopBridges(tracking, state.pairings);
    // Ports this tick's earlier pairings already own, so a later one is told who holds a port it wanted. And whose
    // forward each port is meanwhile, so a pairing listed before its holder does not file it as busy.
    const context: PassContext = {
        mutagen,
        tick,
        claimedBy: new Map(),
        holding: recordedForwards(state.pairings),
        tracking,
        bases: watch.bases,
        swapHeld,
        diskHeld,
        holders: watch.holders,
        fate,
        relabels,
        syncListing,
        forwardListing,
        progress,
        say,
    };
    await runPasses(context, dialed, watch.live);
    await restAsleep(context, state.pairings.filter((pairing) => asleep.has(pairing.sandboxId)));
    if (!watch.live()) {
        return "stop";
    }
    await holdThenReport(watch, dialed, tick, syncListing);
    await standingSweeps(context, dialed);
    progress("the end of a pass");
    return "next";
};

// Terminates one sandbox's forward sessions (or every one this agent owns with no id given), read from the
// daemon, not a config baseline: Mutagen keeps a forward's listener bound even after its sandbox is gone.
// A listing that did not answer falls back to what the record says is mirrored, by name: the forwards this agent knows
// it made, rather than none.
export const retirePairingMirror = async (mutagen: string, sandboxId?: string): Promise<number> => {
    const recorded = async (): Promise<string[]> =>
        (await readState()).pairings
            .filter((held) => sandboxId === undefined || held.sandboxId === sandboxId)
            .flatMap((held) => (held.mirroredPorts ?? []).map((port) => forwardSessionName(held.sandboxId, port.port)));
    const names = (await ourForwardSessions(mutagen, sandboxId)) ?? (await recorded());
    if (names.length > 0) {
        await runProcess(mutagen, ["forward", "terminate", ...names], { timeoutMs: MUTAGEN_CALL_TIMEOUT_MS });
    }
    // A stale baseline would make the next reconcile treat gone forwards as already mirrored. The skip set clears
    // too: mirroring-off isn't the same as losing a contest. `ignoredPorts` survives, being a choice rather than a
    // reading: mirroring switched off and back on must not silently take back a number somebody released.
    await updateState((state) => ({
        pairings: state.pairings.map((held) =>
            sandboxId === undefined || held.sandboxId === sandboxId
                ? { ...held, mirroredPorts: [], skippedPorts: [] }
                : held,
        ),
    }));
    return names.length;
};

// Takes ONE port off this device's localhost now rather than at the watcher's next pass, and moves its record with
// it: somebody who just asked for a number back should have it before they can alt-tab, and an agent that is stopped
// (or a sandbox that is unreachable) would otherwise keep reporting the port as mirrored for as long as it stayed
// that way. Answers whether anything was actually taken down, which is the difference between "your localhost is
// yours again" and "that port was never on it".
export const retireMirroredPort = async (mutagen: string, sandboxId: string, port: number): Promise<boolean> => {
    await runProcess(mutagen, ["forward", "terminate", forwardSessionName(sandboxId, port)], { timeoutMs: MUTAGEN_CALL_TIMEOUT_MS });
    let wasMirrored = false;
    await updateState((state) => ({
        pairings: state.pairings.map((held) => {
            if (held.sandboxId !== sandboxId) {
                return held;
            }
            const mirrored = held.mirroredPorts ?? [];
            const live = mirrored.find((forward) => forward.port === port);
            wasMirrored = live !== undefined;
            // Whichever list held the port carries the same three facts, so one lookup re-files it under its new
            // reason; a port the sandbox isn't serving at all has no row to move and gets none invented for it.
            const record = live ?? (held.skippedPorts ?? []).find((skipped) => skipped.port === port);
            const others = (held.skippedPorts ?? []).filter((skipped) => skipped.port !== port);
            return {
                ...held,
                mirroredPorts: mirrored.filter((forward) => forward.port !== port),
                skippedPorts:
                    record === undefined ? others : [...others, { port, host: record.host, reason: "ignored" as const, command: record.command }],
            };
        }),
    }));
    return wasMirrored;
};

// Tears down every forward this agent owns (full uninstall path). The caller has already stopped the resident
// agent; Mutagen's daemon holds forwards regardless.
export const teardownAllForwards = async (mutagen: string, log: Log): Promise<void> => {
    const forwards = await retirePairingMirror(mutagen);
    log(forwards === 0 ? "port mirroring stopped." : `port mirroring stopped; tore down ${plural(forwards, "forward")}.`);
};
