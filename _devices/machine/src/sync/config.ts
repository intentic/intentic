import type { BigIntStats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { undefinedIfMissing } from "@intentic/base/errors";
import { homeDir, writeSecretFile } from "@intentic/local-agent";
import type { PortSkipReason } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceStateCopy } from "@intentic/sandbox-contract/sync/state-copy";
import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import { projectDirNameOf } from "@intentic/sandbox-contract/ids/project-dir";
import { sandboxIdFromUrl } from "@intentic/sandbox-contract/ids/hostnames";
import { slugOfDaemonUrl } from "@intentic/sandbox-run/slug";
import { SANDBOX_CONTAINER_PREFIX } from "@intentic/sandbox-run";
import { z } from "zod";
import { baseDir } from "../config.js";

// Everything the sync half persists: its pairing list (in its own file, separate from the device half's), the
// SSH keypair Mutagen authenticates with, and the known_hosts its ssh writes, plus the enrollment-minted sync
// token. The 0600 floor comes from @intentic/local-agent.
const configPath = join(baseDir, "sync.json");
export const sshKeyPath = join(baseDir, "id_ed25519");
export const knownHostsPath = join(baseDir, "known_hosts");

// The one thing that does NOT live under baseDir: the ssh-config fragment Mutagen's ssh reads. It sits in
// ~/.ssh so the user's own config can pull it in by a relative name, the only include spelling every OpenSSH
// build resolves identically.
export const sshDir = join(homeDir(), ".ssh");
export const sshConfigName = "intentic-machine.conf";
export const sshConfigPath = join(sshDir, sshConfigName);
export const userSshConfigPath = join(sshDir, "config");

// When the watcher last moved; a live pid is not the same fact. The watcher holds its tunnel listeners on the event
// loop, so a rejection that escapes it leaves the process alive while the loop is gone: the pidfile stays claimed and
// mirroring, the git bridge and file sync are silently stopped. Stamped as the loop moves and removed when it ends on
// purpose (heartbeat.ts); read as stalled only past the agent's own restart deadline (the contract's `agentStalled`).
export const mirrorHeartbeatPath = join(baseDir, "mirror.tick");

// One mirrored port: the local bind (same number) + the loopback address the sandbox listener answers at,
// stored so the reconcile can leave unchanged forwards untouched. `command` rides along for the report only.
export interface MirroredPort {
    readonly port: number;
    readonly host: PortSummary["host"];
    readonly command?: string | undefined;
}

// A port the sandbox serves that this machine did NOT put on localhost, and why: the only record that the port
// was ever wanted. `reason` is what the report renders; `heldBy` names the sandbox that won, and is set only when
// the reason is that one.
export interface SkippedPort {
    readonly port: number;
    readonly host: PortSummary["host"];
    readonly reason: PortSkipReason;
    readonly heldBy?: string | undefined;
    readonly command?: string | undefined;
}

// What the daemon granted this machine: "sync" = bidirectional file sync of /work + port mirroring (single
// holder), "mirror" = port mirroring only (unlimited collaborators).
export type SyncMode = "sync" | "mirror";

// HOW THIS DEVICE REACHES THE SANDBOX'S SIDE of a pairing (endpoint.ts). "ssh" is the sandbox's own sync door, through
// its loopback address or its tunnel, and reaches a sandbox wherever it runs, a hosted one included. "docker" is this
// machine's own Docker engine, for a project folder whose sandbox container runs on it: Mutagen's `docker://` transport
// and `docker exec` carry the files, so no key, listener or public address sits on the data path. Absent is ssh, which
// every pairing made before the field existed is.
export type SyncTransport = "ssh" | "docker";

// A name this agent may hand to `docker://` and `docker exec`: a sandbox container as ic names one (sandboxNames in
// @intentic/sandbox-run), and nothing else on the engine. The container is where the folder's files are written, so a
// name that drifted to another container would sync the owner's project into somebody else's sandbox.
export const isSandboxContainerName = (name: string | undefined): name is string =>
    name !== undefined &&
    name.startsWith(SANDBOX_CONTAINER_PREFIX) &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name) &&
    name.length > SANDBOX_CONTAINER_PREFIX.length;

// Pairing key sandboxId namespaces SSH, Mutagen and ports; enrollment syncToken authorizes ports, self-revoke and transport.
// mirrored/skipped ports are reconcile baselines; ignoredPorts and includedPorts are durable user choice. autoHealOff controls cleanup of ignored build residue.
// remoteDir defaults to /work; project pairings target /work/<name>, omit the state copy and the git bridge and alone admit direction/container/deliver options.
// Compute whether sync runs from observed holds (holds.ts), never a second running flag; pairingProblem enforces project/transport invariants.
export interface Pairing {
    readonly sandboxUrl: string;
    readonly sandboxId: string;
    readonly deliver?: DeliverMode | undefined;
    readonly mode: SyncMode;
    readonly localDir?: string;
    readonly syncToken?: string;
    readonly mirroredPorts?: readonly MirroredPort[];
    readonly skippedPorts?: readonly SkippedPort[];
    readonly ignoredPorts?: readonly number[];
    // Ports an agent's own job listens on that the owner asked for here anyway (mirror.ts mirrorsByDefault).
    readonly includedPorts?: readonly number[];
    readonly mirrorOff?: boolean | undefined;
    readonly autoHealOff?: boolean | undefined;
    readonly remoteDir?: string | undefined;
    readonly project?: true | undefined;
    readonly direction?: ProjectDirection | undefined;
    readonly transport?: SyncTransport | undefined;
    readonly container?: string | undefined;
    // (2026-10-05) What this machine knows of the sandbox's own fate, written by its id (`updateSandboxPairings`), since
    // it is the sandbox's and not a folder's. `goneSince` is when a positive "this sandbox
    // no longer exists" was first heard (the edge's `unknown-sandbox`, or this machine's ic no longer holding it, gone.ts),
    // `goneCheckedAt` when it was last asked again, `goneBy` who said so. Past the trash window the pairing is retired
    // (retire.ts); an answer from the sandbox before then clears all three.
    readonly goneSince?: number | undefined;
    readonly goneCheckedAt?: number | undefined;
    readonly goneBy?: GoneWitness | undefined;
    // When the sandbox's ports poll began failing in this outage. Kept on disk because the hour that holds file sync still
    // was counted in memory, so an agent restarted more often than hourly never held a dead sandbox's sessions.
    readonly unreachableSince?: number | undefined;
    // (2026-10-20) When the owner paused this folder's file sync (`sync pause`), the one hold a person lifts (`sync resume`).
    readonly ownerPausedAt?: number | undefined;
    // (2026-10-20) When the cutover of the swap this machine's ic is doing on the sandbox began (holds.ts `holdsSync`),
    // written by the watcher's reading of ic's swaps each pass and cleared once the new version has answered, so the hold
    // outlives ic's record of a swap that leaves none (the dev loop) until that answer.
    readonly swapSince?: number | undefined;
    // (2026-10-20) The container a docker pairing reaches is no longer on this machine's engine, or sits in ic's trash, and
    // the sandbox is not answering (gone.ts `dockerStep`). The sandbox's, so written on every pairing of it; cleared once
    // the container serves as this sandbox again.
    readonly containerAway?: ContainerAway | undefined;
    // The slug this machine's ic lists the sandbox under, recorded the first time it does: the proof that the sandbox is
    // kept HERE, which is what lets ic's listing say it is gone (gone.ts `localVerdict`).
    readonly icSlug?: string | undefined;
    // (2026-10-08) Set by `setup` when the folder it was given already held files and no session of this pairing had
    // compared them yet: the agent makes the folder agree with the sandbox's copy (adopt.ts) before the first session,
    // then clears it. Never on a project pairing, whose folder is the copy that counts.
    readonly adoptFolder?: true | undefined;
    // (2026-10-18) The repos whose git history the bridge stopped fetching for a while, and why (git-bridge.ts). Kept on
    // disk because the wait between tries is what keeps a fetch that cannot finish from running again every pass, and an
    // agent restarted between two tries must not start the count over; and because `status` and the report read it.
    readonly bridgeHolds?: readonly BridgeHold[] | undefined;
    // (2026-10-18) Set while the drive holding `localDir` is nearly full (low-disk.ts), with the reading that said so.
    // Cleared by the watcher alone, once the drive has room again.
    readonly lowDisk?: LowDiskReading | undefined;
    // (2026-10-21) When a bring-back, a restore or a delivery of landed work paused this folder's file sync to write into
    // it (project-transfer.ts `holdStill`), set before its pause and cleared as it lets go. One killed between the two
    // leaves it behind, and the watcher clears it once the folder's lock names no live process (holds.ts).
    readonly transferSince?: number | undefined;
    // (2026-11-24) Since when the sandbox has answered its workspace change signal (changes/sync-changes.ts), written on every
    // pairing of it. While set, its sessions scan the sandbox only as a backstop (mutagen.ts sandboxPollSeconds); cleared
    // only by the sandbox answering that it has no such route, never by a failed ask, so a blip recreates nothing.
    readonly changeSignalSince?: number | undefined;
    // (2026-12-26) The copy of the sandbox's own state kept in `localDir` (changes/state-copy.ts): what the sandbox last
    // said of it, and the last copy made. Absent until it says anything, which is "not wanted"; written only from an
    // answer of the sandbox, so one that cannot be reached for a while turns nothing off.
    readonly stateCopy?: StateCopyRecord | undefined;
}

// The state copy as the pairing keeps it: the contract's own shape (DeviceStateCopySchema), less what is read off
// Mutagen as it is asked.
export type StateCopyRecord = Omit<DeviceStateCopy, "copying">;

// Why the bridge stopped fetching one repo: git went quiet mid-fetch (`stalled`), the fetch was still moving at its
// ceiling (`too-long`), the sandbox's copy is a shallow clone this folder's full history cannot take (`shallow`), or git
// refused for another reason (`failed`).
export type BridgeHoldReason = "stalled" | "too-long" | "shallow" | "failed";

// One held repo: how many fetches in a row did not finish, since when, and when the next one may start.
export interface BridgeHold {
    readonly repo: string;
    readonly reason: BridgeHoldReason;
    readonly failures: number;
    readonly since: number;
    readonly retryAt: number;
}

// The drive reading that holds a pairing for want of room: when, and how much was free of how much.
export interface LowDiskReading {
    readonly since: number;
    readonly freeBytes: number;
    readonly totalBytes: number;
}

// Who said a sandbox is gone: the platform's edge, or this machine's own ic.
export type GoneWitness = "edge" | "local";

// What became of the container a docker pairing reaches: gone from this machine's engine, or in ic's trash.
export type ContainerAway = "missing" | "trashed";

// WHICH PAIRING THIS IS: one per sandbox, so its sandbox id, which keys its Mutagen session, its restore points, its
// listing record and its lock. (2026-10-21) Folders no longer attach to one sandbox per computer, so no pairing carries
// a key of its own (`<sandboxId>~<name>`) any more; one left from then is retired as the file is read (`LEGACY`).
export const pairingKey = (pairing: Pick<Pairing, "sandboxId">): string => pairing.sandboxId;

// The slugs this machine's ic may know a pairing's sandbox by. ic names a sandbox with a public hostname by that
// hostname's first label (`sandbox-<id>`, or the subdomain an owner chose) and one without by the 12-hex id its
// connect token derives, which is the same id the hostname carries. A pairing's URL is that public hostname, so its
// first label, or the id in it, is the slug of the one sandbox it is: the mapping needs no guessing.
export const pairingSlugs = (sandboxUrl: string): string[] => {
    const id = sandboxIdFromUrl(sandboxUrl);
    return [...new Set([slugOfDaemonUrl(sandboxUrl), id].filter((slug): slug is string => slug !== undefined && slug !== ""))];
};

// Whether landed work reaches the folder by itself (`deliverProject`). Read leniently, as `direction` is: only "auto"
// delivers, and anything else, absent or a later release's word, is Bring back by hand.
export type DeliverMode = "auto" | "off";
export const deliversByItself = (pairing: Pick<Pairing, "deliver">): boolean => pairing.deliver === "auto";

// Read leniently, as `direction` is: anything but a docker pairing that names its container is ssh, the transport that
// reaches every sandbox, so a value a later release wrote is never read as a reason to stop syncing.
export const pairingTransport = (pairing: Pick<Pairing, "transport" | "container">): SyncTransport =>
    pairing.transport === "docker" && pairing.container !== undefined ? "docker" : "ssh";

// COPY-FIRST unless the owner opted into two-way. "to-sandbox": the folder flows one way into the sandbox, and what an
// agent changes there comes back only through `sync bring-back`, after a restore point; "both": the two-way sync every
// other pairing has.
export type ProjectDirection = "to-sandbox" | "both";

// Read leniently, and never held to a schema the way the placement below is: absent is every project made before the
// field existed, and a value this build has no word for (a later release's) is read as the protective default rather
// than refusing the whole file, which would stop every pairing's sync.
export const projectDirection = (pairing: Pick<Pairing, "direction">): ProjectDirection => (pairing.direction === "both" ? "both" : "to-sandbox");

// The sandbox folder a pairing syncs.
export const pairingRemoteDir = (pairing: Pick<Pairing, "remoteDir">): string => pairing.remoteDir ?? WORKSPACE_ROOT;

// A PROJECT PAIRING syncs a folder that is the owner's own project, not a copy of the workspace: nothing of the
// sandbox's (its state, its git history) may ever be written into it. Every reader that would write something there
// asks this first.
export const isProjectPairing = (pairing: Pick<Pairing, "project">): boolean => pairing.project === true;

// What is wrong with a pairing's remote side, or undefined. `remoteDir` is where Mutagen writes in the sandbox and,
// through the two-way session, what lands in this device's folder, so it is held to exactly two shapes: /work, or
// one project folder directly under it. A project pairing must be the second (its ignore list no longer shields the
// sandbox's state dir, which only /work holds), and the second is only ever a project's. A pairing reached through
// Docker is held to two more: it is a project's (a workspace pairing's git bridge and state copy ride ssh), and the
// container it names is a sandbox container, since that container is where the folder's files are written.
const pairingProblem = (pairing: PlacementFields): string | undefined => dockerProblem(pairing) ?? remoteDirProblem(pairing);

// What `pairingProblem` reads of a pairing: its placement, and the transport as a plain string (PlacementSchema says why).
type PlacementFields = Pick<Pairing, "remoteDir" | "project" | "container"> & {
    readonly sandboxId?: string | undefined;
    readonly localDir?: string | undefined;
    readonly transport?: string | undefined;
};

const dockerProblem = (pairing: PlacementFields): string | undefined => {
    if (pairing.transport !== "docker") {
        return undefined;
    }
    if (!isProjectPairing(pairing)) {
        return `reaches its sandbox through Docker, which only a project pairing may`;
    }
    return isSandboxContainerName(pairing.container)
        ? undefined
        : `reaches its sandbox through Docker but names no sandbox container (${JSON.stringify(pairing.container)})`;
};

const remoteDirProblem = (pairing: PlacementFields): string | undefined => {
    const inProject = pairing.remoteDir !== undefined && projectDirNameOf(pairing.remoteDir) !== undefined;
    if (pairing.remoteDir !== undefined && pairing.remoteDir !== WORKSPACE_ROOT && !inProject) {
        return `remoteDir ${JSON.stringify(pairing.remoteDir)} is neither ${WORKSPACE_ROOT} nor ${WORKSPACE_ROOT}/<name> (a name starting with a letter or digit, of letters, digits, ".", "_" and "-", and not one the sandbox keeps for itself)`;
    }
    if (isProjectPairing(pairing) && !inProject) {
        return `is a project pairing but syncs ${pairingRemoteDir(pairing)}, not a project folder under ${WORKSPACE_ROOT}`;
    }
    return !isProjectPairing(pairing) && inProject ? `syncs ${pairingRemoteDir(pairing)}, which only a project pairing may` : undefined;
};

// The fields that decide where a pairing's files go, parsed where the file is read; the rest of a pairing is taken as
// this agent wrote it, as it always has been. `transport` stays a plain string here so a word a later release wrote is
// read as ssh (`pairingTransport`) rather than refusing the file; only a docker pairing's container is held to a shape.
// `deliver` is not held here, for the same reason: a word this build does not know reads as off (`deliversByItself`).
const PlacementSchema = z.object({
    sandboxId: z.string(),
    localDir: z.string().optional(),
    remoteDir: z.string().optional(),
    project: z.literal(true).optional(),
    transport: z.string().optional(),
    container: z.string().optional(),
});

// Every pairing, or the first that is wrong, as the one error it is. A file with a pairing like that is refused whole,
// read or written, rather than served in part: a pairing that syncs somewhere this agent cannot vouch for must not
// sync at all, and dropping it would be persisted by the next write as if the owner had unpaired it.
// Two pairings under one key would share a session, a lock and restore points, so that is refused whole too.
const assertPairings = (pairings: readonly unknown[]): void => {
    const keys = new Set<string>();
    for (const raw of pairings) {
        const placement = PlacementSchema.safeParse(raw);
        const problem = placement.success
            ? pairingProblem(placement.data)
            : `is malformed (${placement.error.issues.map((issue) => issue.message).join("; ")})`;
        if (problem !== undefined) {
            throw new SyntaxError(`${configPath}: the pairing for ${placement.success ? pairingKey(placement.data) : "a sandbox"} ${problem}`);
        }
        if (placement.success) {
            const key = pairingKey(placement.data);
            if (keys.has(key)) {
                throw new SyntaxError(`${configPath}: two pairings are filed under ${key}, which names one folder's sync, lock and restore points`);
            }
            keys.add(key);
        }
    }
};

// Every pairing this machine holds, a LIST: one machine legitimately runs a fleet of sandboxes. This file used
// to hold exactly one pairing, so a second `setup` overwrote the ssh fragment, tore down every forward, and
// terminated the first sandbox's file-sync session. Keyed by `pairingKey`, a second pairing is an addition.
export interface SyncState {
    readonly pairings: readonly Pairing[];
}

const parseState = (raw: string | undefined): SyncState => {
    if (raw === undefined) {
        return { pairings: [] };
    }
    const { kept } = splitPairings(raw);
    assertPairings(kept);
    // SAFETY: `assertPairings` held every kept pairing's placement to its schema; the rest of a pairing is taken as this
    // agent wrote it, as it always has been.
    return { pairings: (kept as (Pairing & Markers)[]).map(fromMarkers) };
};

interface CachedSyncState {
    readonly dev: bigint;
    readonly ino: bigint;
    readonly size: bigint;
    readonly mtimeNs: bigint;
    readonly ctimeNs: bigint;
    readonly state: SyncState;
}

// Stat-cached across the resident agent and sync watcher's 5-second ticks; file identity and change time catch atomic
// replacements keeping identical size and mtime, and any error evicts the entry.
let cachedSyncState: CachedSyncState | undefined;

// The state as written. A missing file is an EMPTY pairing list, not an error: every caller has a real answer
// for "nothing has ever been paired here". A file that EXISTS and won't parse is a genuine fault and propagates.
export const readState = async (): Promise<SyncState> => {
    let info: BigIntStats | undefined;
    try {
        info = await stat(configPath, { bigint: true });
    } catch (error) {
        cachedSyncState = undefined;
        info = undefinedIfMissing(error);
    }
    if (info === undefined) {
        return { pairings: [] };
    }
    if (
        cachedSyncState !== undefined &&
        cachedSyncState.dev === info.dev &&
        cachedSyncState.ino === info.ino &&
        cachedSyncState.size === info.size &&
        cachedSyncState.mtimeNs === info.mtimeNs &&
        cachedSyncState.ctimeNs === info.ctimeNs
    ) {
        return cachedSyncState.state;
    }
    let raw: string | undefined;
    try {
        raw = await readFile(configPath, "utf8").catch(undefinedIfMissing);
    } catch (error) {
        cachedSyncState = undefined;
        throw error;
    }
    if (raw === undefined) {
        cachedSyncState = undefined;
        return { pairings: [] };
    }
    let state: SyncState;
    try {
        state = parseState(raw);
    } catch (error) {
        cachedSyncState = undefined;
        throw error;
    }
    cachedSyncState = { dev: info.dev, ino: info.ino, size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs, state };
    return state;
};

/* (2026-10-21) FOLDERS NO LONGER ATTACH TO ONE SANDBOX PER COMPUTER. Each folder gets a sandbox of its own, so the two
   kinds of pairing that design wrote are retired wherever a file still holds them: the folderless "projects host"
   (`projectsHost: true`), which held this computer's sandbox's token and mirrored its ports, and each folder attached to
   it (`key: "<sandboxId>~<name>"`). Every read leaves them out, so nothing syncs them, the next write drops them, and
   the orphan sweep (mutagen.ts `retireOrphanSessions`) ends their sessions and forwards. Their files stay where they
   are on both sides: the folder here, and its copy and its agents' history in that sandbox, which carries on as an
   ordinary one. */
export interface LegacyPairing {
    readonly kind: "projects-host" | "attached";
    readonly sandboxId: string;
    readonly localDir?: string | undefined;
    readonly remoteDir?: string | undefined;
}

// The two retired kinds, as they were written. Read leniently: a pairing that is neither is kept for
// `assertPairings`, which refuses a malformed one as before.
const LegacySchema = z.object({
    sandboxId: z.string(),
    projectsHost: z.literal(true).optional(),
    key: z.string().optional(),
    localDir: z.string().optional(),
    remoteDir: z.string().optional(),
});

// The file's pairing list, split into the pairings this build keeps and the retired ones.
interface SplitPairings {
    readonly kept: readonly unknown[];
    readonly legacy: readonly LegacyPairing[];
}

const splitPairings = (raw: string): SplitPairings => {
    // SAFETY: only the `pairings` list is read off it, and checked to be one just below.
    const parsed = JSON.parse(raw) as Partial<SyncState> | null;
    // Another shape is as unreadable as bad bytes: "no pairings" stops sync and every writer would persist it.
    if (!Array.isArray(parsed?.pairings)) {
        throw new SyntaxError(`${configPath} has no "pairings" list`);
    }
    const kept: unknown[] = [];
    const legacy: LegacyPairing[] = [];
    for (const entry of parsed.pairings) {
        const old = LegacySchema.safeParse(entry);
        if (old.success && old.data.projectsHost === true) {
            legacy.push({ kind: "projects-host", sandboxId: old.data.sandboxId });
        } else if (old.success && old.data.key !== undefined) {
            legacy.push({ kind: "attached", sandboxId: old.data.sandboxId, localDir: old.data.localDir, remoteDir: old.data.remoteDir });
        } else {
            kept.push(entry);
        }
    }
    return { kept, legacy };
};

// The sentence a retired pairing is said with, once.
const legacyRetiredSentence = (legacy: LegacyPairing): string =>
    legacy.kind === "attached"
        ? `${legacy.localDir ?? "a folder"} stopped syncing with ${legacy.sandboxId}: folders no longer share one sandbox per computer. Its copy (${legacy.remoteDir ?? WORKSPACE_ROOT}) and its agents' history stay in that sandbox, and the folder keeps its files.`
        : `${legacy.sandboxId} is no longer this computer's sandbox for folders: it carries on as an ordinary sandbox, with everything in it, and its ports are no longer mirrored here.`;

// Takes the retired pairings out of the file and says each once. Idempotent: a file without any is left alone, and a
// file another write already rewrote has none left to say. What ends their sessions is the orphan sweep that follows.
export const retireLegacyPairings = async (log: (line: string) => void): Promise<readonly LegacyPairing[]> => {
    const raw = await readFile(configPath, "utf8").catch(undefinedIfMissing);
    if (raw === undefined) {
        return [];
    }
    const retired = splitPairings(raw).legacy;
    if (retired.length === 0) {
        return [];
    }
    // A write of the state as read, which leaves them out.
    await updateState((state) => state);
    for (const legacy of retired) {
        log(legacyRetiredSentence(legacy));
    }
    return retired;
};

// (2026-10-20) The pause markers each rule kept before file sync's holds were read off facts (holds.ts), translated on
// read into the facts they stood for and gone from the file at its next write. A marker whose fact the pairing already
// keeps (the gone mark, the outage clock) translates to nothing. A person's pause kept no marker at all: holds.ts
// `adoptOwnerPauses` takes those from Mutagen once.
interface Markers {
    readonly fileSyncAutoPaused?: unknown;
    readonly fileSyncSwapPaused?: unknown;
    readonly fileSyncPausedFor?: unknown;
    readonly fileSyncLowDisk?: { readonly since: number; readonly freeBytes: number; readonly totalBytes: number; readonly paused?: unknown };
}
const fromMarkers = (raw: Pairing & Markers): Pairing => {
    const { fileSyncAutoPaused: auto, fileSyncSwapPaused: swap, fileSyncPausedFor: away, fileSyncLowDisk: low, ...pairing } = raw;
    if (auto === undefined && swap === undefined && away === undefined && low === undefined) {
        return raw;
    }
    return {
        ...pairing,
        swapSince: swap === true ? (pairing.swapSince ?? Date.now()) : pairing.swapSince,
        containerAway: away === "container-missing" ? "missing" : away === "container-trashed" ? "trashed" : pairing.containerAway,
        lowDisk: low === undefined ? pairing.lowDisk : { since: low.since, freeBytes: low.freeBytes, totalBytes: low.totalBytes },
    };
};

// Read-modify-write the pairing list: every mutation re-reads first, so a caller mutates what is on disk now.
// This is NOT cross-process exclusion (`setup` stops the watcher before writing, which is what keeps them
// apart); it bounds a lost update to one tick's port baseline rather than a sibling's whole pairing.
// Within this process the writes queue behind each other: the git bridge now runs beside the watcher's pass
// (mirror.ts `startBridge`), and two read-modify-writes interleaved there would let one drop the other's change.
let writing: Promise<unknown> = Promise.resolve();

const readRawState = async (): Promise<string | undefined> => await readFile(configPath, "utf8").catch(undefinedIfMissing);

export const updateState = async (mutate: (state: SyncState) => SyncState): Promise<void> => {
    const run = writing.then(async () => {
        const raw = await readRawState();
        const next = mutate(parseState(raw));
        assertPairings(next.pairings);
        const serialized = JSON.stringify(next, undefined, 2);
        if (raw === serialized) {
            return;
        }
        await writeSecretFile(configPath, baseDir, serialized);
        cachedSyncState = undefined;
    });
    // the caller below awaits `run` and gets its error; the queue only needs to move on.
    writing = run.catch(() => undefined);
    await run;
};

// Add a pairing, or replace the one already held for its sandbox (re-running setup rotates its token). Every other
// pairing survives untouched.
export const upsertPairing = async (pairing: Pairing): Promise<void> =>
    await updateState((state) => ({ pairings: withPairing(state.pairings, pairing) }));

const withPairing = (pairings: readonly Pairing[], pairing: Pairing): Pairing[] => [
    ...pairings.filter((held) => pairingKey(held) !== pairingKey(pairing)),
    pairing,
];

// One pairing, by its key.
export const removePairing = async (key: string): Promise<void> =>
    await updateState((state) => ({ pairings: state.pairings.filter((held) => pairingKey(held) !== key) }));

// One pairing's record rewritten, by its key; every other pairing as it is.
const updatePairing = async (key: string, change: (held: Pairing) => Pairing): Promise<void> =>
    await updateState((state) => ({ pairings: state.pairings.map((held) => (pairingKey(held) === key ? change(held) : held)) }));

// Port mirroring, off. Lives here because the localhost being written to is here: mirroring is the one half
// that changes the device it runs on, and until now the only ways to stop it were unpairing the sandbox or
// revoking the enrollment for every machine at once. Local and durable so it survives a restart and holds while
// the sandbox is unreachable; scoped to one pairing, since a device mirroring three sandboxes has three answers.
export const setMirrorOff = async (key: string, off: boolean): Promise<void> =>
    await updatePairing(key, (held) => ({ ...held, mirrorOff: off ? true : undefined }));

// One port put on one of a pairing's two per-port lists, or taken off it; putting it on one takes it off the other, so
// the two never both hold a number. Stored sorted and deduped, since each is read as a set and shown as a list, and a
// list is absent rather than empty: a pairing in the resting state carries no field for it.
const setPortChoice = async (key: string, list: "ignoredPorts" | "includedPorts", port: number, on: boolean): Promise<void> =>
    await updatePairing(key, (held) => {
        const { ignoredPorts = [], includedPorts = [], ...rest } = held;
        const next = { ignoredPorts, includedPorts };
        const other = list === "ignoredPorts" ? "includedPorts" : "ignoredPorts";
        const without = (ports: readonly number[]): number[] => ports.filter((held_port) => held_port !== port);
        next[list] = on ? [...without(next[list]), port].toSorted((a, b) => a - b) : without(next[list]);
        next[other] = on ? without(next[other]) : next[other];
        return Object.assign(
            { ...rest },
            next.ignoredPorts.length > 0 ? { ignoredPorts: next.ignoredPorts } : undefined,
            next.includedPorts.length > 0 ? { includedPorts: next.includedPorts } : undefined,
        );
    });

// One port this device is not to take, the per-port form of the switch above. Machine-side because the conflict is
// the device's: a number is contended on THIS localhost and free on the next one, so the same sandbox mirrors it
// everywhere else.
export const setPortIgnored = async (key: string, port: number, ignored: boolean): Promise<void> =>
    await setPortChoice(key, "ignoredPorts", port, ignored);

// One port an agent's own job holds, mirrored here all the same: the opposite answer to the default (mirror.ts
// mirrorsByDefault).
export const setPortIncluded = async (key: string, port: number, included: boolean): Promise<void> =>
    await setPortChoice(key, "includedPorts", port, included);

// Clearing derived residue, off. Local and durable for the same reason mirroring's switch is: it decides what this
// agent may delete on THIS device, so it has to hold through a restart and while the sandbox is unreachable.
export const setAutoHealOff = async (key: string, off: boolean): Promise<void> =>
    await updatePairing(key, (held) => ({ ...held, autoHealOff: off ? true : undefined }));

// The owner's pause of one pairing's file sync, set or lifted; the watcher makes Mutagen agree (holds.ts).
export const setOwnerPaused = async (key: string, at: number | undefined): Promise<void> =>
    await updatePairing(key, (held) => ({ ...held, ownerPausedAt: at }));

// A bring-back, restore or delivery holding a folder still while it writes into it, begun or let go (project-transfer.ts).
export const setTransferSince = async (key: string, since: number | undefined): Promise<void> =>
    await updatePairing(key, (held) => ({ ...held, transferSince: since }));

// The swap of a pairing's sandbox on this machine, begun or settled (holds.ts `swapStep`).
export const setSwapSince = async (key: string, since: number | undefined): Promise<void> =>
    await updatePairing(key, (held) => ({ ...held, swapSince: since }));

// The folder compared and made to agree with the sandbox's copy (adopt.ts): nothing left to do before its first session.
export const clearAdoptFolder = async (key: string): Promise<void> => await updatePairing(key, (held) => ({ ...held, adoptFolder: undefined }));

// The drive under a pairing's folder short of room, with its reading; undefined says it has room again (low-disk.ts).
export const setLowDisk = async (key: string, reading: LowDiskReading | undefined): Promise<void> =>
    await updatePairing(key, (held) => ({ ...held, lowDisk: reading }));

// One repo's hold set or cleared; the key is absent once nothing is held, as the resting state carries no field.
export const setBridgeHold = async (key: string, repo: string, hold: BridgeHold | undefined): Promise<void> =>
    await updatePairing(key, (held) => {
        const { bridgeHolds = [], ...rest } = held;
        const next = [...bridgeHolds.filter((entry) => entry.repo !== repo), ...(hold === undefined ? [] : [hold])];
        return next.length === 0 ? rest : { ...rest, bridgeHolds: next };
    });

// Holds for repos the sandbox no longer lists: a repo deleted there has nothing left to wait for.
export const pruneBridgeHolds = async (key: string, repos: readonly string[]): Promise<void> => {
    const present = new Set(repos);
    await updatePairing(key, (held) => {
        const { bridgeHolds = [], ...rest } = held;
        const next = bridgeHolds.filter((entry) => present.has(entry.repo));
        return next.length === 0 ? rest : { ...rest, bridgeHolds: next };
    });
};

// Whether the sandbox pushes its changes. Answers whether the record moved: the pairing's session is then no longer what
// this build would make.
export const setChangeSignal = async (sandboxId: string, pushes: boolean): Promise<boolean> => {
    let moved = false;
    await updatePairing(sandboxId, (held) => {
        moved = (held.changeSignalSince !== undefined) !== pushes;
        return moved ? { ...held, changeSignalSince: pushes ? Date.now() : undefined } : held;
    });
    return moved;
};

// What changed of a sandbox's state copy, kept beside the rest of its record; a failure given as undefined is over.
export const noteStateCopy = async (sandboxId: string, change: Partial<StateCopyRecord>): Promise<void> =>
    await updatePairing(sandboxId, (held) => ({ ...held, stateCopy: { wanted: false, ...held.stateCopy, ...change } }));

// The sandbox's fate; undefined clears it (the sandbox answered again).
export const setSandboxGone = async (
    sandboxId: string,
    gone: { readonly since: number; readonly checkedAt: number; readonly by: GoneWitness } | undefined,
): Promise<void> =>
    await updatePairing(sandboxId, (held) => ({
        ...held,
        goneSince: gone?.since,
        goneCheckedAt: gone?.checkedAt,
        goneBy: gone?.by,
    }));

export const setUnreachableSince = async (sandboxId: string, since: number | undefined): Promise<void> =>
    await updatePairing(sandboxId, (held) => ({ ...held, unreachableSince: since }));

// The container a docker pairing reaches, away or back (gone-watch.ts `checkContainers`).
export const setContainerAway = async (sandboxId: string, away: ContainerAway | undefined): Promise<void> =>
    await updatePairing(sandboxId, (held) => ({ ...held, containerAway: away }));

export const setIcSlug = async (sandboxId: string, slug: string): Promise<void> =>
    await updatePairing(sandboxId, (held) => ({ ...held, icSlug: slug }));

// A docker pairing moved onto ssh: the sandbox no longer runs in this machine's engine but still answers at its address
// (gone.ts `dockerStep`).
export const moveSandboxToSsh = async (sandboxId: string): Promise<void> =>
    await updatePairing(sandboxId, (held) => {
        const { transport: _transport, container: _container, ...rest } = held;
        return rest;
    });

// Stored spelled out rather than as an absent key: the file says which way the owner chose. An agent older than the
// field carries it through every write but a `setup` (each spreads the pairing it read), and its drift check never
// compared the sync mode, so it keeps the copy-first session it finds unless something else about that session drifted.
export const setProjectDirection = async (key: string, direction: ProjectDirection): Promise<void> =>
    await updatePairing(key, (held) => ({ ...held, direction }));
