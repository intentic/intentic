import { hostname, platform } from "node:os";
import { readTextIfExists } from "@intentic/base/fs";
import { cachedAsync } from "@intentic/base/held";
import { livePidRecord } from "@intentic/local-agent";
import type { DeviceAgent, DeviceCopy, DevicePairing, DevicePort, DeviceReport } from "@intentic/sandbox-contract/schemas/devices";
import { runPidPath } from "../config.js";
import { installedBuild } from "../installed.js";
import { machineId } from "../machine-id.js";
import { wslEnvironment } from "../environments/wsl.js";
import { deliversByItself, isProjectPairing, mirrorHeartbeatPath, type Pairing, pairingKey, pairingSlugs, readState, type SyncState } from "./config.js";
import { syncHolds } from "./holds.js";
import { type LiveEndpoint, type LiveSession, readAllSessions, sessionName, sessionsByName, sessionStateOf, stateSessionName } from "./mutagen.js";
import { ensureMutagen } from "./binary/mutagen-binary.js";

// Everything this agent knows about the device, in one shape fed to `status`, `status --json`, the mirror
// watcher's post, and the device connection's `report` call, so they can't drift. No docker scan: enumerating a machine's containers
// is the disclosure this design avoids, so containers are no part of a report — they are asked for by name, through
// the host door's `list_sandboxes`, and land beside the report on the reader's row.

// Liveness needs both the held pid and the last finished pass: a dead agent still holds its pidfile (tunnel
// listeners keep it alive), so `running` alone can misreport a stopped mirror as healthy. Undefined means no pass has
// finished yet.
const lastTick = async (): Promise<number | undefined> => {
    const raw = await readTextIfExists(mirrorHeartbeatPath);
    const stamped = Number(raw?.trim());
    return Number.isFinite(stamped) && stamped > 0 ? stamped : undefined;
};

// Two facts, not one: the agent's own build (from its pidfile stamp) and the build installed on disk, since a
// swapped binary leaves a live agent running the old code. `installed` is passed in because it costs a syscall/spawn.
// The loop's stamp only while something is paired (2026-10-21): with nothing paired no loop runs and none is owed, so a
// stamp still on disk (the loop that ended with its last pairing, an agent that died) is not a loop that stopped.
const agentState = async (installed: string | undefined, paired: boolean): Promise<DeviceAgent> => {
    const [resident, lastTickAt] = await Promise.all([livePidRecord(runPidPath), paired ? lastTick() : undefined]);
    return { running: resident !== undefined, pid: resident?.pid, build: resident?.build, installed, lastTickAt };
};

// Every session the daemon held as the report was built, by name (mutagen.ts readAllSessions): one read for the whole
// report. Undefined when Mutagen was not consulted at all, which is not the same as a daemon holding nothing.
export type LiveSessions = ReadonlyMap<string, LiveSession>;

// What the record says holds a pairing back, beside whatever Mutagen says: read off the pairing, so stated whether or not
// Mutagen was consulted. `heldBy` is the one answer to whether its file sync should run (holds.ts), and is said even when
// empty (2026-10-21): an absent one is how a reader tells an agent older than holds, whose Mutagen pause it takes for the
// owner's, so leaving it out while nothing held read a session Mutagen had not resumed yet as the owner's Pause. The
// rest only while it holds, as the rest of a resting pairing says nothing; the low-disk reading is the one hold that
// carries a figure.
const withHolds = (row: DevicePairing, pairing: Pairing, now: number): DevicePairing => {
    row.heldBy = syncHolds(pairing, now);
    if (pairing.lowDisk !== undefined) {
        const { since, freeBytes, totalBytes } = pairing.lowDisk;
        row.lowDisk = { since, freeBytes, totalBytes };
    }
    if (pairing.bridgeHolds !== undefined && pairing.bridgeHolds.length > 0) {
        row.bridgeHolds = [...pairing.bridgeHolds];
    }
    return row;
};

// The copy of the sandbox's own state (changes/state-copy.ts), said for every folder holding /work whether it is wanted
// or not: a report without it is an older agent's, which copies whatever the sandbox says. Its session rests paused, so
// one that is not is a copy being made.
const stateCopyOf = (sessions: LiveSessions | undefined, pairing: Pairing): DevicePairing["stateCopy"] => {
    if (pairing.mode !== "sync" || isProjectPairing(pairing)) {
        return undefined;
    }
    const session = sessions?.get(stateSessionName(pairingKey(pairing)));
    const copying = pairing.stateCopy?.wanted === true && session !== undefined && session.paused !== true;
    return { wanted: false, ...pairing.stateCopy, ...(copying ? { copying } : {}) };
};

// The slug this machine's ic knows the pairing's sandbox by: the one it listed (`icSlug`), else the one its address
// carries (config.ts `pairingSlugs`). The desktop app reads a folder's sandbox off the pairing alone, so it starts or
// forgets that sandbox by this.
const slugOf = (pairing: Pairing): { readonly slug?: string } => {
    const slug = pairing.icSlug ?? pairingSlugs(pairing.sandboxUrl)[0];
    return slug === undefined ? {} : { slug };
};

// HOW FAR A SESSION'S COPY IS, in Mutagen's own counts (the contract's DeviceCopySchema), so a folder's page can measure
// its first copy without anything walking the folder a second time (2026-10-21: the page drew a bar that only swept,
// and a reader could not tell a copy under way from one that would never come).

// What one end is receiving while it stages a pass (Mutagen's `ReceiverState`): files of this pass in, and bytes in.
interface LiveStaging {
    readonly receivedFiles?: number;
    readonly expectedFiles?: number;
    readonly totalReceivedSize?: number;
}

// A connected end, as `sync list --template {{json .}}` prints it beside its address: what its last scan held (ignored
// paths left out, a zero left out too) and, while it receives, how far that is.
type CountedEndpoint = LiveEndpoint & {
    readonly scanned?: boolean;
    readonly files?: number;
    readonly totalFileSize?: number;
    readonly stagingProgress?: LiveStaging;
};

type CountedSession = Pick<LiveSession, "status"> & { readonly alpha: CountedEndpoint; readonly beta: CountedEndpoint };

/**
 * The sending end's last scan and what the receiving end has of the pass it stages. Whichever end Mutagen says is
 * staging receives; otherwise this device sends, as alpha, which it is in every session a pairing makes. Undefined
 * while neither end has said anything.
 */
export const copyOf = (session: CountedSession | undefined): DeviceCopy | undefined => {
    if (session === undefined) {
        return undefined;
    }
    const [from, to] = session.status === `staging-alpha` ? [session.beta, session.alpha] : [session.alpha, session.beta];
    const scanned = from.scanned === true;
    const staging = to.stagingProgress;
    if (!scanned && staging === undefined) {
        return undefined;
    }
    return {
        files: scanned ? (from.files ?? 0) : undefined,
        bytes: scanned ? (from.totalFileSize ?? 0) : undefined,
        stagedFiles: staging === undefined ? undefined : (staging.receivedFiles ?? 0),
        stagingFiles: staging?.expectedFiles,
        stagedBytes: staging === undefined ? undefined : (staging.totalReceivedSize ?? 0),
    };
};

const pairingReport = (sessions: LiveSessions | undefined, pairing: Pairing, now: number): DevicePairing => {
    // Stated on every pairing rather than inferred from an empty port list: "nothing is listening" and "this device
    // was told not to" look identical otherwise, and only one has anything for a reader to do.
    const mirroring = pairing.mirrorOff === true ? "off" : "on";
    // Which sandbox folder the local one holds, stated only where it is not /work itself, so every older reader's
    // picture of every other pairing holds.
    const remote = pairing.remoteDir === undefined ? {} : { remoteDir: pairing.remoteDir };
    // Whether a project folder takes landed work by itself, stated only where it is said, as the remote dir is.
    const kind = {
        ...slugOf(pairing),
        ...(pairing.deliver === undefined ? {} : { deliver: deliversByItself(pairing) ? ("auto" as const) : ("off" as const) }),
    };
    // A mirror-only enrollment has no file sync to ask about; the absent status is a fact about the mode, not a
    // failed read.
    if (pairing.mode !== "sync" || sessions === undefined) {
        return withHolds({ sandboxId: pairing.sandboxId, mode: pairing.mode, localDir: pairing.localDir, ...remote, ...kind, mirroring, stateCopy: stateCopyOf(sessions, pairing) }, pairing, now);
    }
    // A sync pairing with no session is carried as the absence of a status, not a word for it, so every reader
    // renders it the same way instead of inventing a default. sessionStateOf resolves Mutagen's omitted zero.
    const live = sessions.get(sessionName(pairingKey(pairing)));
    const session = sessionStateOf(live);
    return withHolds(
        {
            sandboxId: pairing.sandboxId,
            mode: pairing.mode,
            localDir: pairing.localDir,
            ...remote,
            ...kind,
            mirroring,
            mutagenStatus: session.status,
            copy: copyOf(live),
            conflicts: session.conflicts,
            // The stuck paths, not just a count: a number names nothing to look at.
            conflictedPaths: session.conflictedPaths,
            paused: session.paused,
            stateCopy: stateCopyOf(sessions, pairing),
        },
        pairing,
        now,
    );
};

// Both halves of one pairing's port picture: what reached localhost, and what wanted to but couldn't.
const portRows = (pairing: Pairing): DevicePort[] => [
    ...(pairing.mirroredPorts ?? []).map((port): DevicePort => ({
        port: port.port,
        host: port.host,
        sandboxId: pairing.sandboxId,
        state: `mirrored`,
        command: port.command,
    })),
    // The reason comes off the record rather than being re-derived from `heldBy` here: the reconcile is what knows
    // why it passed a port over, and a third reason (an ignore) is indistinguishable from a busy one at this end.
    ...(pairing.skippedPorts ?? []).map((port): DevicePort => ({
        port: port.port,
        host: port.host,
        sandboxId: pairing.sandboxId,
        state: port.reason,
        heldBy: port.heldBy,
        command: port.command,
    })),
];

// `sessions` undefined (Mutagen not consulted) leaves out every session status but still returns pairings, folders,
// ports and the agent. `capturedAt` is stamped here, where the reading happens; downstream ages the report against it.
// `sessions` and `wsl` are passed in for the same reason `agent` is: each costs a read, and this stays a pure shaping
// of what was already gathered.
export const buildReport = (
    state: SyncState,
    sessions: LiveSessions | undefined,
    agent: DeviceAgent,
    capturedAt: number,
    wsl?: { readonly distro: string } | undefined,
    machine?: string | undefined,
): DeviceReport => ({
    // Which computer this is: how a sync enrollment made before its agent could say learns it (the daemon stamps it).
    ...(machine === undefined ? {} : { machineId: machine }),
    hostname: hostname(),
    os: platform(),
    // Omitted rather than set to undefined off WSL, so a report says nothing at all about it instead of saying no.
    ...(wsl === undefined ? {} : { wsl }),
    pairings: state.pairings.map((pairing) => pairingReport(sessions, pairing, capturedAt)),
    ports: state.pairings.flatMap(portRows),
    agent,
    capturedAt,
});

// The report for this machine right now, the one entry point every carrier uses.
// `listed` is the pass's own listing when the watcher has one (mutagen.ts PassListing), so a report costs no second read.
export const deviceReport = async (
    mutagen: string | undefined,
    listed?: () => Promise<LiveSession[] | undefined> | LiveSession[] | undefined,
    preloadedState?: SyncState,
): Promise<DeviceReport> => {
    const [state, wsl] = await Promise.all([preloadedState === undefined ? readState() : Promise.resolve(preloadedState), wslEnvironment()]);
    const agent = await agentState(installedBuild(), state.pairings.length > 0);
    // Read only when some pairing syncs files: a machine that only mirrors ports has no session to ask about.
    const syncing = mutagen !== undefined && state.pairings.some((pairing) => pairing.mode === "sync");
    // A daemon that did not answer leaves every session status out, as Mutagen not consulted does: never "no session".
    const live = syncing ? await (listed ?? (() => readAllSessions(mutagen)))() : undefined;
    const sessions = live === undefined ? undefined : sessionsByName(live);
    return buildReport(state, sessions, agent, Date.now(), wsl, machineId());
};

// One sandbox's slice for posting to it: only its own pairings and ports cross the network. A `mirror` enrollment's
// folder drops too, since it never had a localDir.
export const scopedReport = (report: DeviceReport, sandboxId: string): DeviceReport => ({
    ...report,
    pairings: report.pairings.filter((pairing) => pairing.sandboxId === sandboxId),
    ports: report.ports.filter((port) => port.sandboxId === sandboxId),
});

// Mutagen only where a pairing needs it: resolving it downloads it when absent, which a machine syncing nothing never should.
export const pairedMutagen = async (preloadedState?: SyncState): Promise<string | undefined> =>
    ((preloadedState ?? (await readState())).pairings.length > 0 ? await ensureMutagen() : undefined);

// Coalesce concurrent / back-to-back oRPC `report` pulls across K linked sandboxes into a single Mutagen listing and
// state read while keeping answers fresh within a few seconds.
const MACHINE_REPORT_TTL_MS = 3_000;
const cachedMachineReport = cachedAsync<"", DeviceReport>({ ttlMs: MACHINE_REPORT_TTL_MS, maxEntries: 1 });

// The report the device connection's `report` call answers with.
export const machineReport = async (): Promise<DeviceReport> =>
    await cachedMachineReport.get("", async () => {
        const state = await readState();
        const mutagen = await pairedMutagen(state);
        return await deviceReport(mutagen, undefined, state);
    });
