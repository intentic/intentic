import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { plural } from "@intentic/base/format";
import { parseJsonOr } from "@intentic/base/json";
import type { DeviceConflict, DeviceConflictChange, DeviceConflictNature } from "@intentic/sandbox-contract/schemas/devices";
import type { Log } from "@intentic/local-agent";
import { adoptFolder } from "./project/adopt.js";
import { clearAdoptFolder, isProjectPairing, type Pairing, pairingKey, pairingRemoteDir, projectDirection } from "./config.js";
import { dockerEndpointAnswers, liveIdentity, mutagenForwardUrl, mutagenUrl, pairingEndpoint, type SandboxEndpoint } from "./endpoint.js";
import { labelValue, sessionOwner } from "./environment.js";
import { runProcess } from "./exec.js";
import { mutagenEnv } from "./mutagen-env.js";
import { allowNote, deniedByThePc } from "../release/security-hint.js";
import { projectShell, realProjectRunner, sandboxCopy } from "./project/project-remote.js";
import { readRepoIgnores, reportRepoIgnoreProblemsFrom } from "./ignores/repo-ignores.js";
import {
    type BridgeClones,
    buildOutputBlockers,
    clearConflictResidue,
    type HealConflict,
    ignoreMatcher,
    type ResidueOutcome,
    sweepDerivedResidue,
} from "./ignores/residue.js";
import { bridgeClones } from "./bridge/git-bridge.js";
import { ignoresFor, mutagenSshPath, sanitizeId, sshTransportAnswers } from "./ssh.js";
import { deviceSymlinks, type SymlinkMode } from "./symlinks.js";

// How long one blocking Mutagen call may run before it is abandoned. Generous, since a loaded laptop's daemon can take
// a while to answer a list, but bounded: the mirror loop makes these calls in the same process as the device links and
// the keeper, and a spawnSync on a wedged Mutagen daemon would freeze every one of them with it. A call that runs out
// is ended with everything it started (exec.ts `runProcessSync`) and comes back with a null status (`error.code`
// ETIMEDOUT), which every caller already reads as the call having failed.
export const MUTAGEN_CALL_TIMEOUT_MS = 60_000;

// (2026-10-05) What a create may take, which no call had a bound for: a first `sync create` installs Mutagen's agent in
// the sandbox over the transport (`setup` waits 90 s for one), and a create against a transport that accepts and never
// speaks waited for good, holding the watcher's whole pass behind it. Five minutes is three times setup's own wait.
const MUTAGEN_CREATE_TIMEOUT_MS = 5 * 60_000;

// Prefix every session this agent creates carries, sync and forward alike, so they're all findable again.
export const SESSION_PREFIX = "intentic-";

// WHO OWNS A SESSION, said by the session itself (2026-10-05). One Mutagen daemon serves every Mutagen client of a user:
// this agent's sessions sit beside the owner's own, and "ours" meant a name starting with `intentic-` and nothing more.
// Every session and forward this agent creates from now on carries three labels: its owner (this computer and this
// environment of it, environment.ts `sessionOwner`), the sandbox it is for, and what kind of session it is. An unattended
// sweep acts only on a session labelled with this owner, or on an unlabelled one with the prefix, which is every session
// made before labels; one labelled with ANOTHER owner is never touched, whatever its name says.
const OWNER_LABEL = "intentic-owner";
const SANDBOX_LABEL = "intentic-sandbox";
const KIND_LABEL = "intentic-kind";

// The workspace (or project) sync, the state copy beside it (changes/state-copy.ts), a port forward.
export type SessionKind = "sync" | "state" | "forward";

export interface SessionLabels {
    readonly owner: string;
    readonly sandbox: string;
    readonly kind: SessionKind;
}

export const sessionLabels = (sandboxId: string, kind: SessionKind, owner: string = sessionOwner()): SessionLabels => ({
    owner,
    sandbox: labelValue(sanitizeId(sandboxId)),
    kind,
});

// `--label key=value`, as Mutagen 0.18's `sync create` and `forward create` take it (a repeatable string-slice flag, so
// a value may hold no comma; none of these can).
const labelArgs = (labels: SessionLabels | undefined): string[] =>
    labels === undefined
        ? []
        : ["--label", `${OWNER_LABEL}=${labels.owner}`, "--label", `${SANDBOX_LABEL}=${labels.sandbox}`, "--label", `${KIND_LABEL}=${labels.kind}`];

// Whose a session is, read off its owner label: this agent's own, another owner's, or one made before labels (by this
// agent's older builds, if its name says so). A session of another owner is never this agent's to change.
export type Ownership = "ours" | "theirs" | "unlabelled";
export const ownershipOf = (labels: Readonly<Record<string, string>> | undefined, owner: string): Ownership => {
    const said = labels?.[OWNER_LABEL];
    return said === undefined || said === "" ? "unlabelled" : said === owner ? "ours" : "theirs";
};

// The Mutagen session name (letters/digits/dashes) that `sync list/pause/resume/terminate` target, from a pairing's key
// (config.ts `pairingKey`, its sandbox id). (2026-10-21) A folder attached to one sandbox per computer had a session
// named `intentic-<sandbox>--<name>-<hash>`; none is made any more, and the orphan sweep ends one left behind.
export const sessionName = (key: string): string => `${SESSION_PREFIX}${sanitizeId(key)}`;

// The state copy's session, carrying the sandbox's state dir one-way (changes/state-copy.ts). Hangs off the workspace
// session's name rather than its own prefix, so prefix-based sweeps (oursIn, parseOrphanSyncNames) still find it.
export const stateSessionName = (key: string): string => `${sessionName(key)}-state`;

// Every session a pairing may have here, the workspace's first: what a pause and an end reach. The state copy's exists
// only once a person turned it on for the sandbox, so a name of these is looked up before it is handed to Mutagen:
// `sync terminate a b` fails whole on one unresolved name.
export const syncSessionNames = (pairing: Pick<Pairing, "sandboxId" | "project">): readonly string[] => {
    const key = pairingKey(pairing);
    return isProjectPairing(pairing) ? [sessionName(key)] : [sessionName(key), stateSessionName(key)];
};

// The sessions a pairing is to have, which the orphan sweep keeps. The state copy's only while the sandbox says it is
// wanted, so the sweep is what ends one nobody asked for: an older agent's, which every workspace pairing had
// (2026-12-26), one turned off, and one in a project's folder, which is its owner's own. Ending it removes no file.
export const wantedSessionNames = (pairing: Pick<Pairing, "sandboxId" | "project" | "stateCopy">): readonly string[] => {
    const key = pairingKey(pairing);
    return pairing.stateCopy?.wanted === true && !isProjectPairing(pairing) ? [sessionName(key), stateSessionName(key)] : [sessionName(key)];
};

// One forward session per port, deterministically named so reconcile can target it without querying Mutagen's
// session list. The name carries the sandbox id, so a session outlives the config that could name it.
const FORWARD_PREFIX = "intentic-fwd-";
export const forwardSessionName = (sandboxId: string, port: number): string => `${FORWARD_PREFIX}${sanitizeId(sandboxId)}-${port}`;

// One session as a listing names it: its name, its owner label when it carries one, and its identifier. The listing
// prints each as `<name>@<owner>@<identifier>` (LIST_TEMPLATE); a token with no `@` is read as an unlabelled name with
// no identifier, which is also what an older listing (or a test's stand-in for Mutagen) prints. Neither a session name,
// a label value nor an identifier holds `@`, so the split is exact.
export interface ListedSession {
    readonly name: string;
    readonly owner: string | undefined;
    readonly identifier: string | undefined;
}

const present = (text: string | undefined): string | undefined => (text === undefined || text === "" ? undefined : text);

export const listedSessions = (listed: string): ListedSession[] =>
    listed
        .split(/\s+/)
        .filter((token) => token !== "")
        .map((token) => {
            const [name = "", owner, identifier] = token.split("@");
            return { name, owner: present(owner), identifier: present(identifier) };
        });

// Whether a listed session is this agent's own: labelled with `owner`, or unlabelled under this agent's prefix (every
// session made before labels). Anything else is the user's own Mutagen, or another owner's, never ours to terminate.
const isOurs = (session: ListedSession, prefix: string, owner: string): boolean =>
    session.name.startsWith(prefix) && (session.owner === undefined || session.owner === owner);

// Session names from a `list` listing, narrowed to this agent's own.
const oursIn = (listed: string, prefix: string, owner: string): string[] =>
    listedSessions(listed)
        .filter((session) => isOurs(session, prefix, owner))
        .map((session) => session.name);

// What to hand `terminate` for these names out of one listing: each of this agent's sessions under them by its
// identifier, so a session another owner made under the same name is never taken along; by name where the listing
// carried no identifier.
export const terminateTargetsIn = (listed: string, names: readonly string[], prefix: string, owner: string): string[] => {
    const wanted = new Set(names);
    return [
        ...new Set(
            listedSessions(listed)
                .filter((session) => wanted.has(session.name) && isOurs(session, prefix, owner))
                .map((session) => session.identifier ?? session.name),
        ),
    ];
};

// Parses the sandbox id off a forward name by its trailing digit port, immune to dashes in the id.
const FORWARD_NAME = new RegExp(`^${FORWARD_PREFIX}(.+)-(\\d+)$`);

// This agent's forward sessions, optionally narrowed to one sandbox. Parses the name rather than testing a
// prefix, since `intentic-fwd-sandbox-a-` is itself a prefix of `intentic-fwd-sandbox-a-b-5173`.
export const parseForwardNames = (listed: string, owner: string, sandboxId?: string): string[] => {
    const names = oursIn(listed, FORWARD_PREFIX, owner);
    if (sandboxId === undefined) {
        return names;
    }
    const wanted = sanitizeId(sandboxId);
    return names.filter((name) => FORWARD_NAME.exec(name)?.[1] === wanted);
};

// Forward sessions belonging to no pairing still held: Mutagen keeps a forward's listener bound after its sandbox
// is gone, so its port reads as busy until something terminates it.
export const parseOrphanForwardNames = (listed: string, keptSandboxIds: readonly string[], owner: string): string[] => {
    const kept = new Set(keptSandboxIds.map(sanitizeId));
    return parseForwardNames(listed, owner).filter((name) => {
        const held = FORWARD_NAME.exec(name)?.[1];
        return held === undefined || !kept.has(held);
    });
};

// This agent's file-sync sessions minus the ones still held; retired only when nothing claims them, never merely
// because another pairing arrived. Forward sessions share the prefix but never appear in `sync list`, so they aren't
// caught here.
export const parseOrphanSyncNames = (listed: string, keep: readonly string[], owner: string): string[] => {
    const kept = new Set(keep);
    return oursIn(listed, SESSION_PREFIX, owner).filter((name) => !kept.has(name));
};

// Each session's name, owner label and identifier, one token per session. `index` on a session without labels yields
// the empty string, so an unlabelled session prints as `<name>@@<identifier>`.
const LIST_TEMPLATE = `{{range .}}{{.Name}}@{{index .Labels "${OWNER_LABEL}"}}@{{.Identifier}} {{end}}`;

// THE DAEMON THAT ANSWERS IS NOT ALWAYS THIS AGENT'S VERSION. A Mutagen daemon refuses every client of another version
// ("client/daemon version mismatch (daemon restart recommended)"), and this agent's previous copy may be the one that
// started it. Every listing failed that way, and every failed listing read as "no sessions": the report said nothing
// synced, a session about to be converged read as missing and was created again, and the sweep found nothing to
// retire. Now a failed listing is a failure (undefined, which every caller reads as "skip this"), and a version mismatch
// restarts the daemon with this agent's copy, at most once per DAEMON_RESTART_MS. Sessions are kept on disk by the
// daemon and come back with it.
const VERSION_MISMATCH = /version mismatch/i;
const DAEMON_RESTART_MS = 30 * 60_000;
let daemonRestartedAt = Number.NEGATIVE_INFINITY;

// A DAEMON THAT IS NOT RUNNING, as a client with autostart off says it (mutagen-env.ts): the connection to it fails.
// Only the watcher brings one back, at most once per DAEMON_START_MS, since a daemon that will not start would
// otherwise be tried on every listing of every pass. Everything else (status, a report read by the desktop app, a
// one-shot command) reads the daemon as down and says so.
const DAEMON_DOWN = /unable to connect to daemon|is the daemon running/i;
const DAEMON_START_MS = 60_000;
let daemonStartedAt = Number.NEGATIVE_INFINITY;

// Where the daemon's events are said, set by the watcher (mirror.ts); a one-shot command says nothing of them. Set is
// also what makes this process the one that starts a daemon that went down (above).
let daemonLog: Log | undefined;
export const sayDaemonEventsTo = (log: Log | undefined): void => {
    daemonLog = log;
};
// Read by the binary's own fallback, which says so too when PATH's copy stands in (mutagen-binary.ts).
export const daemonEventLog = (): Log | undefined => daemonLog;

// What a failed call's stderr says of the daemon it asked: another version than the client, or not running. Read by the
// recovery below and by the move off the shared data directory (mutagen-move.ts).
// Mutagen 0.18's client words a version mismatch only so; an unmatched wording reads as a plain failure, which restarts nothing and moves nothing
export const saysVersionMismatch = (stderr: string): boolean => VERSION_MISMATCH.test(stderr);
// Mutagen 0.18's client says no more than these words; an unmatched wording leaves the daemon down until the watcher's next start, which starts it outright
export const saysDaemonDown = (stderr: string): boolean => DAEMON_DOWN.test(stderr) && !saysVersionMismatch(stderr);

// Whether a failed call's stderr is a version mismatch, and the restart that answers it was made now. Exported for the
// rule's own test.
export const restartsDaemonFor = (stderr: string, now: number, lastRestart: number): boolean =>
    saysVersionMismatch(stderr) && now - lastRestart >= DAEMON_RESTART_MS;

// Whether a failed call's stderr is a daemon that is not running, and this process is the watcher, due to start it.
// Exported for the rule's own test.
export const startsDaemonFor = (stderr: string, watcher: boolean, now: number, lastStart: number): boolean =>
    watcher && saysDaemonDown(stderr) && now - lastStart >= DAEMON_START_MS;

// Starts this agent's Mutagen daemon, or finds it running: `daemon start` returns at once when one holds the data
// directory. The only call that starts one (mutagen-env.ts): setup, the watcher's start, and the recovery below.
export const startMutagenDaemon = async (mutagen: string): Promise<boolean> =>
    (await runProcess(mutagen, ["daemon", "start"], { timeoutMs: MUTAGEN_CALL_TIMEOUT_MS })).status === 0;

// Coalesce concurrent daemon recoveries so two overlapping async callers (watcher + oRPC report) don't double-restart.
let recovering: Promise<boolean> | undefined;

const recoverDaemon = async (mutagen: string, stderr: string): Promise<boolean> => {
    if (recovering !== undefined) {
        return await recovering;
    }
    const now = Date.now();
    if (startsDaemonFor(stderr, daemonLog !== undefined, now, daemonStartedAt)) {
        daemonStartedAt = now;
        recovering = startMutagenDaemon(mutagen)
            .then((started) => {
                daemonLog?.(
                    `the Mutagen daemon was not running; ${started ? "started it again" : "could not start it, and will try again shortly"}.`,
                );
                return started;
            })
            .finally(() => {
                recovering = undefined;
            });
        return await recovering;
    }
    if (!restartsDaemonFor(stderr, now, daemonRestartedAt)) {
        return false;
    }
    daemonRestartedAt = now;
    recovering = (async () => {
        // `daemon stop` connects without the version check, so it reaches a daemon of any version.
        await runProcess(mutagen, ["daemon", "stop"], { timeoutMs: MUTAGEN_CALL_TIMEOUT_MS });
        const started = await startMutagenDaemon(mutagen);
        daemonLog?.(
            `the Mutagen daemon running here is another version than this agent's (${mutagen}); ${started ? "restarted it with this agent's copy" : "could not restart it"}. Its sessions are kept on disk and come back with it.`,
        );
        return started;
    })().finally(() => {
        recovering = undefined;
    });
    return await recovering;
};

// One async Mutagen listing: stdout when it answered, undefined when it did not. A version mismatch restarts the
// daemon (above) and asks once more. Async so the resident event loop serving SSH tunnels and WS links never stalls.
const listCall = async (mutagen: string, args: readonly string[]): Promise<string | undefined> => {
    const run = async () => await runProcess(mutagen, args, { timeoutMs: MUTAGEN_CALL_TIMEOUT_MS });
    const first = await run();
    if (first.status === 0) {
        return first.stdout;
    }
    if (!(await recoverDaemon(mutagen, first.stderr))) {
        return undefined;
    }
    const again = await run();
    return again.status === 0 ? again.stdout : undefined;
};

// Raw name listing for one session kind, undefined when the daemon did not answer: never read as "nothing there".
export const listSessionNames = async (mutagen: string, kind: "forward" | "sync"): Promise<string | undefined> =>
    await listCall(mutagen, [kind, "list", "--template", LIST_TEMPLATE]);

// Every forward session in the daemon that is ours, all of them, or just one sandbox's; undefined when Mutagen did not
// answer.
export const ourForwardSessions = async (mutagen: string, sandboxId?: string): Promise<string[] | undefined> => {
    const listed = await listSessionNames(mutagen, "forward");
    return listed === undefined ? undefined : parseForwardNames(listed, sessionOwner(), sandboxId);
};

// The ports one sandbox's live forwards are bound to, read off their names. The per-tick reconcile works from the
// persisted baseline, which cannot see a session that baseline lost; this is the only thing that can.
export const parseForwardPorts = (listed: string, sandboxId: string, owner: string): number[] =>
    parseForwardNames(listed, owner, sandboxId).flatMap((name) => {
        const port = Number(FORWARD_NAME.exec(name)?.[2]);
        return Number.isInteger(port) ? [port] : [];
    });

// Undefined when Mutagen did not answer, which the stranded sweep reads as "nothing known", never as "nothing held".
export const forwardedPorts = async (mutagen: string, sandboxId: string, listed?: string): Promise<number[] | undefined> => {
    const raw = listed ?? (await listSessionNames(mutagen, "forward"));
    return raw === undefined ? undefined : parseForwardPorts(raw, sandboxId, sessionOwner());
};

// Binds the same local port and pipes it to the sandbox's recorded loopback address; `host` matters because a
// `localhost` bind inside the sandbox can land on ::1 only (Vite), where 127.0.0.1 is refused. The sandbox's side is
// reached the way its pairing reaches it (endpoint.ts): over ssh, or straight into its container through Docker.
export const mutagenForwardArgs = (args: {
    readonly name: string;
    readonly port: number;
    readonly remote: SandboxEndpoint;
    readonly host: string;
    // Who made it (OWNER_LABEL); absent only where a caller builds the arguments to look at them.
    readonly labels?: SessionLabels | undefined;
}): string[] => [
    "forward",
    "create",
    "--name",
    args.name,
    ...labelArgs(args.labels),
    `tcp:127.0.0.1:${args.port}`,
    mutagenForwardUrl(args.remote, `tcp:${args.host.includes(":") ? `[${args.host}]` : args.host}:${args.port}`),
];

// Everything a file-sync session is made of: the two endpoints plus the findable name. One shape describes both
// what to create and what a live session is compared against. `remote` is how the sandbox's side is reached
// (endpoint.ts), part of the session's identity: a session made over ssh is not the one a docker pairing wants.
export interface SyncSessionSpec {
    readonly name: string;
    readonly localDir: string;
    readonly remote: SandboxEndpoint;
    readonly remoteDir: string;
    // Two-way for the both-edited workspace; one-way replica for the state copy, whose only writer is the sandbox; one-way
    // safe for a copy-first project (syncMode).
    readonly mode: SyncSessionMode;
    readonly ignores: readonly string[];
    // Which end is alpha: Mutagen's one-way modes always propagate alpha→beta, so the state copy must put the sandbox
    // first. Getting this backwards would not fail loudly, it would silently overwrite the sandbox's state with the
    // laptop's.
    readonly from: "local" | "sandbox";
    // Links are carried only where this device can create them (symlinks.ts). Where it cannot, they are left out
    // rather than failed on every cycle.
    readonly symlinks: SymlinkMode;
    // Seconds between the sandbox side's own scans (SANDBOX_POLL_SECONDS). That side is only ever polled
    // (SANDBOX_WATCH_MODE), so this is both how late a change made there arrives and how often one can cost this device a
    // cycle. Absent where neither end is watched or polled, and a cycle runs only when one is asked for (the state copy).
    readonly pollSeconds?: number;
    // Who made it, for which sandbox, as what (OWNER_LABEL). Absent from a spec built only to compare a session against,
    // and then not compared either; present on every spec the watcher converges.
    readonly labels?: SessionLabels | undefined;
}

// Mutagen's names for the modes, as `sync create --sync-mode` takes them and `sync list` prints them back.
export type SyncSessionMode = "two-way-safe" | "one-way-safe" | "one-way-replica";

// COPY-FIRST: a project folder flows one way, this device (alpha) to the sandbox (beta), unless its owner opted into
// two-way. One-way-safe, measured against Mutagen 0.18.1 (README): this device's edits, creations and deletions reach
// the sandbox; nothing the sandbox does ever reaches this device; a file an agent changes or creates there is kept
// (a change as a conflict, a creation silently) rather than overwritten, and one it deletes is put back from here.
// Nothing an agent does in the sandbox can empty the owner's folder, which is what two-way let an `rm -rf` do.
export const syncMode = (pairing: Pick<Pairing, "project" | "direction">): "two-way-safe" | "one-way-safe" =>
    isProjectPairing(pairing) && projectDirection(pairing) === "to-sandbox" ? "one-way-safe" : "two-way-safe";

// The workspace session for a pairing: name and alias namespace on the sandbox id; the remote side is /work, or the
// project folder a project pairing syncs (config.ts), and each kind gets its own ignore list (ssh.ts).
export const sessionSpec = (
    pairing: Pairing & { readonly localDir: string },
    symlinks: SymlinkMode,
    owner?: string,
    repoPatterns?: readonly string[],
): SyncSessionSpec => ({
    name: sessionName(pairingKey(pairing)),
    localDir: pairing.localDir,
    remote: pairingEndpoint(pairing),
    remoteDir: pairingRemoteDir(pairing),
    mode: syncMode(pairing),
    ignores: ignoresFor(pairing, repoPatterns),
    from: "local",
    symlinks,
    pollSeconds: sandboxPollSeconds(pairing),
    ...(owner === undefined ? {} : { labels: sessionLabels(pairing.sandboxId, "sync", owner) }),
});

// Seconds between the sandbox endpoint's own scans. Mutagen's default is 10, and that number is the whole latency of a
// change made in the sandbox reaching the device: Mutagen's Linux agent has no recursive watcher, so the poll is what
// notices. The device's own end is left at the default, since Windows and macOS watch recursively for real.
const SANDBOX_POLL_SECONDS = 2;

// A SANDBOX THAT PUSHES ITS CHANGES IS SCANNED ONLY AS A BACKSTOP (2026-11-24). One that answers the workspace change
// signal (changes/sync-changes.ts) asks for a cycle itself when a path the session carries changes, and the scan is then only for
// what the signal cannot see: a change while the follow was reconnecting, or one in a folder the daemon's watcher prunes
// and this session carries (`.yarn`, the Python tools' caches). Measured on rog, the 2-second scan of ~18k entries was
// 3.6% of a core for the synchronizer in the sandbox all day.
// Five minutes, not the 30 seconds it was until 2026-12-26: a scan is one stat per entry, cheap from memory and a disk
// read each once memory runs short. On the owner's busy sandbox the two sessions' agents made 18% of all its disk reads
// (44.5 of 251 million in 26 hours) while carrying next to nothing, and every agent's small command waited behind them.
// A reconnected follow asks for a cycle itself (sync-changes.ts movedSince), so only the pruned folders wait this long.
// Changing it recreates a session through the drift check below, from a settled state like any other rule.
export const SIGNALLED_POLL_SECONDS = 300;

const sandboxPollSeconds = (pairing: Pick<Pairing, "changeSignalSince">): number =>
    pairing.changeSignalSince === undefined ? SANDBOX_POLL_SECONDS : SIGNALLED_POLL_SECONDS;

// THE SANDBOX SIDE IS SCANNED ON ITS TIMER AND ON NOTHING ELSE. Mutagen's default there (`portable`) also puts inotify
// watches on the 50 paths that changed last, after the first change (an idle agent holds none, which is how it once
// measured as unwatched), and rescans the whole tree on every write to one of them, at most 10 ms apart. A file written
// all the time (a growing transcript, a log, a dev database) then drives a cycle per write here whatever the interval
// says: measured over a sandbox's own state, a 60 s interval still ran 312 cycles in three minutes. Forced polling makes
// the interval the bound it reads as, one change cycle per interval at most, at the price of a hot file's change waiting
// for the next tick like any other.
const SANDBOX_WATCH_MODE = "force-poll";

// Neither end watched, polled or scanned but in a cycle that was asked for. Measured against Mutagen 0.18.1 by the
// sandbox side's own file calls: none on being made, on a resume, on a reconnect or on a restart of the daemon, where a
// forced poll scans on each of them, whatever its interval.
const UNWATCHED_MODE = "no-watch";

// What a session made without the flag polls at, and what protobuf JSON leaves out when it says nothing.
const MUTAGEN_DEFAULT_POLL_SECONDS = 10;

// The mode is pinned explicitly, so a version bump or global config can't silently switch it to clobbering.
// No --ignore-vcs: it misses the pointer-file .git this layout leaves; IGNORES' bare `.git` covers that instead.
export const mutagenCreateArgs = (spec: SyncSessionSpec, paused: boolean): string[] => {
    const local = spec.localDir;
    const remote = mutagenUrl(spec.remote, spec.remoteDir);
    // Which endpoint the SANDBOX is for this session, since the state copy runs the other way round: polling the device
    // faster instead would cost a rescan of the laptop's disk and still leave the unwatched side on 10 seconds.
    const sandboxSide = spec.from === "local" ? "beta" : "alpha";
    const watch =
        spec.pollSeconds === undefined
            ? ["--watch-mode", UNWATCHED_MODE]
            : [`--watch-mode-${sandboxSide}`, SANDBOX_WATCH_MODE, `--watch-polling-interval-${sandboxSide}`, String(spec.pollSeconds)];
    return [
        "sync",
        "create",
        "--name",
        spec.name,
        "--sync-mode",
        spec.mode,
        ...labelArgs(spec.labels),
        // Pinned for the same reason, and even where it is Mutagen's default: a user's global config must not decide
        // whether this session tries to create links on a device that cannot.
        "--symlink-mode",
        spec.symlinks,
        ...(paused ? ["--paused"] : []),
        ...spec.ignores.flatMap((pattern) => ["--ignore", pattern]),
        ...watch,
        "--stage-mode-beta",
        "neighboring",
        // `from` decides which endpoint is alpha, since direction is endpoint order for a one-way session.
        ...(spec.from === "local" ? [local, remote] : [remote, local]),
    ];
};

// What the drift check and report read off a live session. Protobuf JSON omits defaults, so absent here can mean
// the zero value, not unknown; every field stays optional rather than defaulted.

// Mutagen's kind for content it scanned and will never carry: everything under an ignore pattern. It is recorded at
// all so that a directory deletion knows it would be destroying something unsynchronized — which is exactly why an
// ignored `node_modules` stops the sandbox's `rm -rf` of its parent from ever reaching this device.
const UNTRACKED = "untracked";

// One side of a snapshot entry (entry.proto). Only `kind` is read, and only to tell ignored content from a real file.
interface LiveEntry {
    readonly kind?: string;
}

// One side's edit to a path (change.proto): `old`/`new` presence is the whole message, absent old means created,
// absent new means deleted.
interface LiveChange {
    readonly path?: string;
    readonly old?: LiveEntry | null;
    readonly new?: LiveEntry | null;
}

// A conflicted path plus its colliding changes; `root` is the session-relative path from conflict.proto.
interface LiveConflict {
    readonly root?: string;
    readonly alphaChanges?: readonly LiveChange[];
    readonly betaChanges?: readonly LiveChange[];
}

// How a live session's endpoint, or the session as a whole, watches (`--watch-mode[-alpha|-beta]`) and how often it
// polls (`--watch-polling-interval[-alpha|-beta]`).
interface LiveWatch {
    readonly mode?: string;
    readonly pollingInterval?: number;
}

// One end of a live session, as `sync list --template {{json .}}` prints it.
export interface LiveEndpoint {
    readonly protocol?: string;
    readonly host?: string;
    readonly path?: string;
    readonly watch?: LiveWatch;
}

// The protocol a live end was made with. Mutagen prints it, but a reader of an end that carries none (a fixture, an
// older print) can still tell: no host is this machine, and a host with no protocol is the ssh every session before
// docker pairings was made over.
const liveProtocol = (end: LiveEndpoint): string => end.protocol ?? (end.host === undefined ? "local" : "ssh");

export interface LiveSession {
    // The name it was created with, which several sessions may share (readSessions); read where one listing of every
    // session is looked up by name (sessionsByName).
    readonly name?: string;
    // `mode` in `sync list --template {{json .}}`, spelled as `--sync-mode` takes it; absent on a session created
    // without that flag, which Mutagen runs two-way-safe (liveMode).
    readonly mode?: string;
    // The session-wide polling interval, which an endpoint's own overrides (livePollSeconds).
    readonly watch?: LiveWatch;
    // What tells one session from another under a shared name. Names are not unique; identifiers are.
    readonly identifier?: string;
    // Both ends carry an optional host since a session may run either way (the state copy's alpha is the sandbox);
    // protobuf omits a local endpoint's host, so undefined means "this machine". `protocol` is `local`, `ssh` or
    // `docker` as Mutagen prints it; read with a fallback (liveProtocol), since nothing before this build compared it.
    readonly alpha: LiveEndpoint;
    readonly beta: LiveEndpoint;
    readonly ignore: { readonly paths?: readonly string[]; readonly vcs?: boolean };
    // No mode means the session was created without `--symlink-mode`, which every Mutagen version reads as portable.
    readonly symlink?: { readonly mode?: string };
    readonly paused?: boolean;
    readonly status?: string;
    // Cycles finished since the session last connected. Mutagen resets its whole state (conflicts included) whenever a
    // session disconnects or is paused, and fills the conflicts in again only when a cycle reconciles, so until this is
    // above zero an empty `conflicts` means "not known yet", never "none".
    readonly successfulCycles?: number;
    readonly conflicts?: readonly LiveConflict[];
    // Conflicts left out of the list above; the list is capped for display, never the true count.
    readonly excludedConflicts?: number;
    // What it was created with by `--label` (OWNER_LABEL); absent on a session made before this agent labelled them.
    readonly labels?: Readonly<Record<string, string>>;
}

// The session of this name, or undefined if none: a non-zero exit is Mutagen's "no match" or an unreachable
// daemon, and the create that follows fails loudly with the real reason.
// EVERY session under that name, not the first of them. Mutagen allows several to share one, and two synchronizers
// on one pair of roots flag each other's writes as conflicts and neither ever converges: measured on a dogfooding
// machine as 2 identical sessions, 108 conflicts, and nothing propagating in either direction while a status of
// "Watching for changes" claimed all was well. Reading `[0]` hid the second one from every check below.
const readSessions = async (mutagen: string, name: string, listing?: PassListing): Promise<LiveSession[] | undefined> => {
    const all = listing === undefined ? await listSessions(mutagen, [name]) : await listing.read();
    return all === undefined ? undefined : listing === undefined ? all : all.filter((session) => session.name === name);
};

// Every session the daemon holds, in ONE `sync list`: what a report reads, rather than a process per session. Spawning
// is what that read costs on Windows, and the report runs every 15 seconds over every pairing, the paused and the long
// gone included: a dogfooding PC with 10 pairings spawned 80 Mutagen processes a minute for it. A daemon that does not
// answer is undefined, which the report reads as Mutagen not consulted, never as a daemon holding nothing.
export const readAllSessions = async (mutagen: string): Promise<LiveSession[] | undefined> => await listSessions(mutagen, []);

// ONE LISTING A PASS (2026-11-24). The holds check, heals, orphan sweeps and the report each read every session; a pass
// reads it once here and hands it to all of them, and whoever changes what it says (a pause, a resume, a create, a
// terminate) drops it so the next reader asks again. A listing that did not answer is not kept.
export interface PassListing {
    readonly read: () => Promise<LiveSession[] | undefined>;
    readonly invalidate: () => void;
}

export const passListing = (list: () => Promise<LiveSession[] | undefined> | LiveSession[] | undefined): PassListing => {
    let held: Promise<LiveSession[] | undefined> | undefined;
    return {
        read: async () => {
            if (held !== undefined) {
                return await held;
            }
            const pending = Promise.resolve(list());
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

// `sync list <name>` exits non-zero both for a name it holds no session under and for a daemon that did not answer.
// Asking by name would make those one answer, so a name is looked up in the whole listing instead: a name it lacks is
// an empty list, a failed listing is undefined.
const listSessions = async (mutagen: string, names: readonly string[]): Promise<LiveSession[] | undefined> => {
    const listed = await listCall(mutagen, ["sync", "list", "--template", "{{json .}}"]);
    if (listed === undefined) {
        return undefined;
    }
    // SAFETY: Mutagen's own JSON rendering of its session list (null when it holds none), and every field read off it
    // is optional in LiveSession, so a field this build does not know or one Mutagen left out reads as absent. An answer
    // that is not that JSON is no answer.
    const parsed = parseJsonOr(listed, undefined);
    if (parsed === undefined) {
        return undefined;
    }
    const sessions = (parsed as LiveSession[] | null) ?? [];
    return names.length === 0 ? sessions : sessions.filter((session) => session.name !== undefined && names.includes(session.name));
};

// That listing by name, the first session under each name kept: Mutagen lists by creation time and duplicates are converged away rather than described.
export const sessionsByName = (sessions: readonly LiveSession[]): ReadonlyMap<string, LiveSession> => {
    const byName = new Map<string, LiveSession>();
    for (const session of sessions) {
        if (session.name !== undefined && !byName.has(session.name)) {
            byName.set(session.name, session);
        }
    }
    return byName;
};

// Two-way-safe flags conflicts by path, not just a count; alpha is always this device (workspace session is
// created local-first). Mutagen truncates the list it reports, so the count is the true total and paths are capped
// again here.
export const CONFLICT_PATHS_MAX = 24;

// A REPOSITORY IS NOT BUILD OUTPUT. `.git` sits in the session's ignore list beside `node_modules`, so Mutagen scans
// it the same way and calls it untracked — but no build puts a repository back, and a clone whose remote has gone has
// its history nowhere else. Reported as a creation, which is what it is: the classification below then reads the
// standoff as two real copies, which is a person's call, rather than as residue a button may delete unasked.
const REPOSITORY = ".git";
const isRepository = (path: string | undefined): boolean => (path ?? "").split("/").includes(REPOSITORY);

// Created, deleted, or modified, from which side of a change is present; neither present says nothing rather
// than guessing. A creation whose content is ignored is reported as `untracked` instead, because nobody created it and
// nothing is lost by removing it — the distinction the whole classification below rests on.
const changeKind = (change: LiveChange | undefined): DeviceConflictChange | undefined => {
    if (change === undefined) {
        return undefined;
    }
    const before = change.old !== undefined && change.old !== null;
    const after = change.new !== undefined && change.new !== null;
    if (!before) {
        const ignored = change.new?.kind === UNTRACKED && !isRepository(change.path);
        return after ? (ignored ? "untracked" : "created") : undefined;
    }
    return after ? "modified" : "deleted";
};

// What one side did, for the row. A conflict rooted at a directory carries its changes UNDERNEATH that root rather than
// at it, so there is usually nothing to match and the side has to be summarised: unanimous kinds are that kind, and a
// mixed side reports anything that is not `untracked`. The asymmetry is deliberate — `untracked` licenses deleting the
// directory unasked, so it is claimed only when every change on that side is ignored content and never when one real
// file sits among them.
const sideKind = (changes: readonly LiveChange[] | undefined, root: string): DeviceConflictChange | undefined => {
    const atRoot = changes?.find((change) => (change.path ?? "") === root);
    if (atRoot !== undefined) {
        return changeKind(atRoot);
    }
    const kinds = (changes ?? []).map(changeKind);
    if (kinds.length === 0) {
        return undefined;
    }
    return kinds.every((kind) => kind === kinds[0]) ? kinds[0] : (kinds.find((kind) => kind !== UNTRACKED) ?? kinds[0]);
};

// The one conflict shape that is not a disagreement: one side holds nothing but ignored content, the other deleted the
// directory holding it. Everything else is two real copies and a person's call.
const natureOf = (local: DeviceConflictChange | undefined, sandbox: DeviceConflictChange | undefined): DeviceConflictNature =>
    (local === "untracked" && sandbox === "deleted") || (sandbox === "untracked" && local === "deleted") ? "derived-leftover" : "both-edited";

const conflictedPath = (conflict: LiveConflict, ignored: (path: string) => boolean, untracked: readonly string[] | undefined): DeviceConflict => {
    // An empty root is the synced folder itself; a change's path is the fallback when the conflict carried none.
    const path = conflict.root ?? conflict.alphaChanges?.[0]?.path ?? conflict.betaChanges?.[0]?.path ?? "";
    const sandbox = sideKind(conflict.betaChanges, path);
    const localChange = sideKind(conflict.alphaChanges, path);
    // The Devices page offers cleanup for this classification. The live ignore rules also cover private files and
    // repository-specific data, so only classify a deletion as clearable when all its blockers are build output.
    const local =
        localChange === UNTRACKED && sandbox === "deleted" && buildOutputBlockers(path, untracked, ignored) === undefined ? "created" : localChange;
    return {
        path,
        ...(local === undefined ? {} : { local }),
        ...(sandbox === undefined ? {} : { sandbox }),
        nature: natureOf(local, sandbox),
    };
};

// What the heal needs, in one `sync list`: every conflict the daemon reports, classified and UNCAPPED (the report caps
// what it shows; a heal that saw only the first 24 would clear those, leave the session wedged on the rest, and say it
// had succeeded), beside the ignore list the LIVE session carries. That list, not this build's IGNORES: Mutagen freezes
// it at creation, so a session made by an older agent decides what "ignored" means by the rules it was born with.
export interface SessionConflicts {
    readonly ignores: readonly string[];
    readonly conflicts: readonly HealConflict[];
    // Whether the list is the session's own verdict: running, and reconciled at least once since it last connected.
    // A paused or reconnecting session lists no conflicts because it has not looked yet (successfulCycles).
    readonly cycled: boolean;
}

// Every path this device's side holds at a conflict, when ALL it did there was hold content the session ignores (a
// `.git` included: Mutagen scans a repository as untracked, whatever the row calls it). Undefined when one real change
// sits among them. Read by the heal only, never put in a report.
const untrackedOf = (conflict: LiveConflict): readonly string[] | undefined => {
    const changes = conflict.alphaChanges ?? [];
    const untracked = changes.every((change) => (change.old === undefined || change.old === null) && change.new?.kind === UNTRACKED);
    const paths = changes.flatMap((change) => (change.path === undefined ? [] : [change.path]));
    return untracked && paths.length > 0 && paths.length === changes.length ? paths : undefined;
};

export const healConflictOf = (conflict: LiveConflict, ignored: (path: string) => boolean): HealConflict => {
    const untracked = untrackedOf(conflict);
    const row = conflictedPath(conflict, ignored, untracked);
    return untracked === undefined ? row : { ...row, untracked };
};

// Whether a listed session's conflicts can be believed: see `successfulCycles`.
export const sessionCycled = (session: Pick<LiveSession, "paused" | "successfulCycles">): boolean =>
    session.paused !== true && Number(session.successfulCycles ?? 0) > 0;

// Undefined for no session of that name, "unanswered" when Mutagen did not say: a heal skips both, a replacement waiting
// to settle must not read the second as "nothing standing".
const readSessionConflicts = async (mutagen: string, name: string, listing?: PassListing): Promise<SessionConflicts | "unanswered" | undefined> => {
    const sessions = await readSessions(mutagen, name, listing);
    if (sessions === undefined) {
        return "unanswered";
    }
    const session = sessions[0];
    if (session === undefined) {
        return undefined;
    }
    const ignores = session.ignore.paths ?? [];
    const ignored = ignoreMatcher(ignores);
    return { ignores, conflicts: (session.conflicts ?? []).map((conflict) => healConflictOf(conflict, ignored)), cycled: sessionCycled(session) };
};

// Asks for a cycle now rather than at the watcher's leisure. Always `--skip-wait`: this is called from the resident
// agent, a full cycle over a large workspace outlives any tick, and Mutagen's own filesystem watch picks the change up
// regardless — the flush only stops it waiting for a coalescing window it has no reason to keep.
export const flushSession = async (mutagen: string, name: string): Promise<void> => {
    await runProcess(mutagen, ["sync", "flush", "--skip-wait", name], { timeoutMs: MUTAGEN_CALL_TIMEOUT_MS });
};

export const conflictsFrom = (
    session: Pick<LiveSession, "conflicts" | "excludedConflicts">,
    ignores: readonly string[] = [],
): { count: number; paths: DeviceConflict[] } | undefined => {
    const listed = session.conflicts ?? [];
    const excluded = Number(session.excludedConflicts ?? 0);
    const count = listed.length + (Number.isFinite(excluded) ? excluded : 0);
    // Absent means "none reported", not zero; never interpolated into a sentence about what's wrong.
    if (count === 0) {
        return undefined;
    }
    const ignored = ignoreMatcher(ignores);
    return { count, paths: listed.slice(0, CONFLICT_PATHS_MAX).map((conflict) => conflictedPath(conflict, ignored, untrackedOf(conflict))) };
};

// Keeps Mutagen's status word instead of a traffic light; halted states name their own cause. `exists` is
// separate from `status` since protobuf omits the zero value ("disconnected"), which would else look like no session.
export interface SessionState {
    readonly exists: boolean;
    readonly status?: string | undefined;
    readonly paused?: boolean | undefined;
    readonly conflicts?: number | undefined;
    readonly conflictedPaths?: DeviceConflict[] | undefined;
}

// What a report says of a session already read (or of none).
export const sessionStateOf = (session: LiveSession | undefined): SessionState => {
    if (session === undefined) {
        return { exists: false };
    }
    const conflicts = conflictsFrom(session, session.ignore.paths);
    // An omitted status is the enum's zero value, which is Mutagen's own "disconnected", named rather than dropped.
    return {
        exists: true,
        status: session.status ?? "disconnected",
        paused: session.paused,
        conflicts: conflicts?.count,
        conflictedPaths: conflicts?.paths,
    };
};

// Which of these session names the daemon actually has. `sync list a b` is all-or-nothing, one unresolved name
// fails the whole call, so callers ask this first and name the rest themselves.
// Undefined when Mutagen did not answer: a caller that read that as "none" would create a second session over a folder,
// or resume nothing it paused.
export const existingSyncSessions = async (mutagen: string, names: readonly string[], listing?: PassListing): Promise<string[] | undefined> => {
    const owner = sessionOwner();
    if (listing !== undefined) {
        const all = await listing.read();
        if (all === undefined) {
            return undefined;
        }
        const held = new Set(
            all
                .filter(
                    (session) =>
                        session.name !== undefined && session.name.startsWith(SESSION_PREFIX) && ownershipOf(session.labels, owner) !== "theirs",
                )
                .map((session) => session.name!),
        );
        return names.filter((name) => held.has(name));
    }
    const listed = await listSessionNames(mutagen, "sync");
    if (listed === undefined) {
        return undefined;
    }
    const held = new Set(oursIn(listed, SESSION_PREFIX, owner));
    return names.filter((name) => held.has(name));
};

// Pauses these sessions in one call: answers whether Mutagen took it. What to pause is holds.ts's to say.
export const pauseSessions = async (mutagen: string, names: readonly string[]): Promise<boolean> =>
    names.length === 0 || (await runProcess(mutagen, ["sync", "pause", ...names], { timeoutMs: MUTAGEN_CALL_TIMEOUT_MS })).status === 0;

// A RESUME IS ONE CALL PER SESSION, AWAITED, AND READ BACK (2026-10-19, README "File sync holds still"). One call over
// several stops at the first session that cannot connect (just after a swap, the usual case), a blocking one starves the
// transport it connects through (exec.ts), and Mutagen unpauses a session before it connects, so only a listing says
// whether the resume took. Answers whether none of the names is paused now; false when the listing got no answer.
export const resumeSessions = async (mutagen: string, names: readonly string[]): Promise<boolean> => {
    for (const name of names) {
        // one session per call, so one that cannot connect does not stop the next one's resume
        await runProcess(mutagen, ["sync", "resume", name], { timeoutMs: MUTAGEN_CALL_TIMEOUT_MS });
    }
    const after = names.length === 0 ? [] : await listSessions(mutagen, names);
    return after !== undefined && !after.some((session) => session.paused === true);
};

// Whether a live session joins the same two folders the spec does, in the same direction. Which endpoint should hold
// what follows the spec's direction; a state copy with reversed ends must never read as "close enough" — it would
// upload instead of download. A remote dir that moved (a pairing set up again for another folder in the sandbox) is a
// different pair of ends as much as a local one is, and so is the same folder reached another way: a session made over
// ssh is replaced once its pairing reaches the sandbox through Docker, and the other way round.
export const sameEnds = (session: Pick<LiveSession, "alpha" | "beta">, spec: SyncSessionSpec): boolean => {
    const local: Required<Pick<LiveEndpoint, "protocol" | "path">> & { readonly host: undefined } = {
        protocol: "local",
        host: undefined,
        path: spec.localDir,
    };
    const remote = { ...liveIdentity(spec.remote), path: spec.remoteDir };
    const [alpha, beta] = spec.from === "local" ? [local, remote] : [remote, local];
    const matches = (live: LiveEndpoint, wanted: { readonly protocol: string; readonly host: string | undefined; readonly path: string }): boolean =>
        live.path === wanted.path && live.host === wanted.host && liveProtocol(live) === wanted.protocol;
    return matches(session.alpha, alpha) && matches(session.beta, beta);
};

// The mode a live session runs in. Protobuf JSON omits the default, and a session created without `--sync-mode` (none of
// this agent's) runs Mutagen's default, two-way-safe.
const liveMode = (session: Pick<LiveSession, "mode">): string => session.mode ?? "two-way-safe";

// How a live session watches its sandbox side, and how often it polls it: that endpoint's own setting, else the
// session's, else Mutagen's default, each absent from the JSON when it was never set. Which endpoint is the sandbox
// follows the spec's direction.
const sandboxWatch = (session: Pick<LiveSession, "alpha" | "beta">, from: SyncSessionSpec["from"]): LiveWatch | undefined =>
    (from === "local" ? session.beta : session.alpha).watch;

const liveWatchMode = (session: Pick<LiveSession, "alpha" | "beta" | "watch">, from: SyncSessionSpec["from"]): string =>
    sandboxWatch(session, from)?.mode ?? session.watch?.mode ?? "portable";

const livePollSeconds = (session: Pick<LiveSession, "alpha" | "beta" | "watch">, from: SyncSessionSpec["from"]): number =>
    sandboxWatch(session, from)?.pollingInterval ?? session.watch?.pollingInterval ?? MUTAGEN_DEFAULT_POLL_SECONDS;

// Whether a live session watches as the spec says: the sandbox's side on its forced poll, or neither side at all.
const watchesAsSpec = (session: LiveSession, spec: SyncSessionSpec): boolean =>
    spec.pollSeconds === undefined
        ? liveWatchMode(session, "local") === UNWATCHED_MODE && liveWatchMode(session, "sandbox") === UNWATCHED_MODE
        : liveWatchMode(session, spec.from) === SANDBOX_WATCH_MODE && livePollSeconds(session, spec.from) === spec.pollSeconds;

// Whether the running session is what this build would create. Mutagen freezes config at `sync create` with no
// edit verb, so a stale ignore list means a session that will never behave like this version says. The mode is part of
// it: a project whose direction changed, or one an older agent created two-way, is recreated in the mode it now has.
// So is how the sandbox side is scanned: a session an older agent made rescans on every write to a busy file for as long
// as it runs.
const sessionMatchesSpec = (session: LiveSession, spec: SyncSessionSpec): boolean => {
    return (
        sameEnds(session, spec) &&
        liveMode(session) === spec.mode &&
        watchesAsSpec(session, spec) &&
        session.ignore.vcs !== true &&
        (session.ignore.paths ?? []).join("\n") === spec.ignores.join("\n") &&
        // A session made before the mode was pinned carries none, and that is portable. It must still match a portable
        // spec: otherwise every paired device would recreate its sessions on the first start of this build.
        (session.symlink?.mode ?? "portable") === spec.symlinks
    );
};

// HOW MANY SESSIONS ONE PASS MAY RECREATE ONLY TO LABEL THEM (2026-10-05). Mutagen has no verb that adds a label to a
// session that exists, so a session made before labels gets its owner only by being made again. That is never needed
// for correctness (an unlabelled session under this agent's prefix is still read as its own), and each one costs a
// rescan of both sides, so it is paced: one per pass of the watcher, and only where a replacement is safe anyway (the
// sandbox answers; a two-way session has settled, readyForReplacement). A recreate of a two-way session over two copies
// that already agree rescans and transfers nothing; paced, a machine with twenty sessions takes a couple of hours to
// carry labels on all of them instead of rescanning everything in its first minute.
export interface RelabelBudget {
    readonly take: () => boolean;
}

export const relabelBudget = (count: number): RelabelBudget => {
    let left = count;
    return {
        take: () => {
            if (left <= 0) {
                return false;
            }
            left -= 1;
            return true;
        },
    };
};

// Converges the session to this build's spec: creates if missing, recreates if drifted, since recreating is the
// only way to change ignores. Cheap when content already matches (a rescan, not a re-download); one made while the
// pairing is held (holds.ts) is made paused. Answers whether the session now IS the spec: false means something was put
// off (a create that failed is thrown instead, a session waiting for its labels until a pass has room for it), and the
// watcher tries again on its cadence rather than at its next start. The state copy's session is not this one's to make:
// it is made as its first copy is (changes/state-copy.ts).
export const ensureSyncSession = async (
    mutagen: string,
    pairing: Pairing,
    log: Log,
    held: boolean,
    relabels: RelabelBudget,
    listing?: PassListing,
): Promise<boolean> => {
    if (pairing.mode !== "sync" || pairing.localDir === undefined) {
        return true; // a mirror-only enrollment has no file sync at all: just port forwards
    }
    const placed = { ...pairing, localDir: pairing.localDir };
    const repoIgnores = readRepoIgnores(placed.localDir, isProjectPairing(pairing));
    if (pairing.adoptFolder === true && !(await adoptBeforeFirstSession(mutagen, placed, log, repoIgnores.patterns, listing))) {
        return false;
    }
    const symlinks = await deviceSymlinks();
    if (symlinks.refusal !== undefined) {
        log(
            `${pairingKey(pairing)}: this device cannot create symbolic links (${symlinks.refusal}), so its file sync leaves them out instead of failing on each one every cycle. On Windows, turning on Developer Mode lets the next start of this agent carry them.`,
        );
    }
    reportRepoIgnoreProblemsFrom(pairingKey(pairing), repoIgnores.problems, log);
    const spec = sessionSpec(placed, symlinks.mode, sessionOwner(), repoIgnores.patterns);
    return await convergeSession(mutagen, spec, { log, answers: transportAnswers(pairing), relabels, held, clones: bridgeClones(pairing), listing });
};

// A folder that already held files when it was set up (config.ts `adoptFolder`) is made to agree with the sandbox's copy
// before its first session (adopt.ts). A session that already exists has compared the two itself, so only the flag
// goes. False keeps the pairing pending: no session is made over a folder that could not be compared, and the next pass
// tries again.
const adoptBeforeFirstSession = async (
    mutagen: string,
    pairing: Pairing & { readonly localDir: string },
    log: Log,
    repoPatterns?: readonly string[],
    listing?: PassListing,
): Promise<boolean> => {
    const key = pairingKey(pairing);
    const existing = await existingSyncSessions(mutagen, [sessionName(key)], listing);
    if (existing === undefined) {
        return false;
    }
    if (existing.length === 0) {
        try {
            await adoptFolder({
                localDir: pairing.localDir,
                sandbox: sandboxCopy(realProjectRunner, projectShell(pairingEndpoint(pairing), mutagenSshPath()), pairingRemoteDir(pairing)),
                ignores: ignoresFor(pairing, repoPatterns),
                log: (line) => log(`${key}: ${line}`),
            });
        } catch (error) {
            log(
                `${key}: ${pairing.localDir} could not be compared with the sandbox's copy (${errorMessage(error)}), so its file sync waits rather than start over two copies that disagree. Retrying later.`,
            );
            return false;
        }
    }
    await clearAdoptFolder(key);
    return true;
};

// Every session under one name except the oldest, by identifier. Mutagen lists sessions by creation time. Terminating
// a duplicate loses nothing, because the one kept holds its own record of what the two ends last agreed on. Replacing
// them all at once instead waits for a settled pair of roots, and duplicates are what keep one from settling: each
// flags the other's writes as conflicts.
export const surplusSessions = (sessions: readonly LiveSession[]): string[] =>
    sessions.slice(1).flatMap((session) => (session.identifier === undefined ? [] : [session.identifier]));

// One synchronizer per name before anything else is decided. After a terminate the list is read again rather than assumed: if
// it did not take, the duplicates are still there, and convergePlan replaces them all from a settled state as
// it did before. Undefined when Mutagen did not answer.
const retireSurplus = async (
    mutagen: string,
    name: string,
    sessions: LiveSession[],
    log: Log,
    listing?: PassListing,
): Promise<LiveSession[] | undefined> => {
    const surplus = surplusSessions(sessions);
    if (surplus.length === 0) {
        return sessions;
    }
    listing?.invalidate();
    await runProcess(mutagen, ["sync", "terminate", ...surplus], { timeoutMs: MUTAGEN_CALL_TIMEOUT_MS });
    log(
        `${name}: ${sessions.length} sync sessions shared this name and flagged each other's writes as conflicts; kept the oldest and terminated the rest.`,
    );
    return await readSessions(mutagen, name);
};

// What to do with what `sync list <name>` answered. Kept pure and beside `sessionMatchesSpec` so the one case that
// cost a dogfooding machine its file sync — SEVERAL sessions under one name, each flagging the other's writes as
// conflicts — is a rule with a test rather than a branch inside a process spawner. "relabel" is a session that is
// everything the spec says but made before labels (RelabelBudget says when that is acted on); a spec with no labels
// never asks for them, and a session labelled with another owner is never this function's to see (convergeSession).
export const convergePlan = (sessions: readonly LiveSession[], spec: SyncSessionSpec): "keep" | "create" | "replace" | "relabel" => {
    if (sessions.length === 0) {
        return "create";
    }
    const only = sessions.length === 1 ? sessions[0] : undefined;
    if (only === undefined || !sessionMatchesSpec(only, spec)) {
        return "replace";
    }
    return spec.labels !== undefined && ownershipOf(only.labels, spec.labels.owner) === "unlabelled" ? "relabel" : "keep";
};

// Whether a replacement waits for a settled pair of roots and sweeps residue first (readyForReplacement): only a
// two-way session replaced by another. Everything else is replaced as soon as the sandbox answers:
// - The state copy runs one-way from the sandbox into a folder of its own: nothing of this device's making is there.
// - Into copy-first (one-way-safe): settling flushes the old two-way session, which carries the sandbox's latest
//   changes, an agent's `rm -rf` among them, into the owner's folder one last time; that is what the new mode exists to
//   stop. Its conflicts cost nothing, since the new session never writes to this device, and the sweep removes local
//   content because the sandbox lacks it. Whatever the sandbox holds that the folder does not stays there, for
//   `sync changes` and `sync bring-back`.
// - Out of copy-first (the owner chose `both`): what a one-way-safe session calls a conflict is an agent's edit it
//   kept, two different copies whichever session holds them, so waiting on them would hold the switch until they were
//   brought back, for nothing. A fresh two-way-safe session has no history, so it deletes nothing: it copies what one
//   side alone holds to the other, and reports what differs as a conflict (README). And the sweep reads "absent in the
//   sandbox" as "deleted there", which only two-way syncing makes true.
export const settlesFirst = (spec: Pick<SyncSessionSpec, "mode">, live: readonly Pick<LiveSession, "mode">[]): boolean =>
    spec.mode === "two-way-safe" && live.every((session) => liveMode(session) === "two-way-safe");

// WHAT A REPLACEMENT COSTS, which is why one is never done blind. Mutagen's record of what the two ends last agreed on
// lives inside the session; terminating it throws that away, and the replacement reconciles two trees with no history
// between them. Every path that differs at that moment then reads as created on BOTH sides at once — the one shape
// two-way-safe can never settle — so a session is replaced only from a settled state, and residue is swept first so it
// is not propagated back to the sandbox as empty directories by a sync with nothing to compare against.
// That is a rule about a TWO-WAY session replaced by another, the only replacement that settles first (settlesFirst).
//
// NOT KNOWN IS NOT SETTLED (2026-11-30). Mutagen empties a session's state whenever it disconnects or is paused and
// lists its conflicts again only once a cycle has reconciled, so a session paused for a hold, or reconnecting because
// this agent just restarted for its own update (its transport goes with it), lists none. Read as "nothing standing",
// that let a release's new rules recreate a session over a standing conflict seconds after the agent came back: the
// sandbox's deletion of `site/`, held back on this device by the git bridge's clone, became a fresh session's
// "this device has it, the sandbox does not" and was copied back into /work, on every sandbox paired here. Over the same
// two folders the replacement now waits for a session that has looked; one moving to another folder has nothing of
// this to inherit, and may never connect again where it was.
const readyForReplacement = async (
    mutagen: string,
    spec: SyncSessionSpec,
    live: readonly LiveSession[],
    log: Log,
    clones: BridgeClones | undefined,
): Promise<boolean> => {
    if (!settlesFirst(spec, live)) {
        return true;
    }
    await flushSession(mutagen, spec.name);
    const held = await readSessionConflicts(mutagen, spec.name);
    // A listing that did not answer says nothing about what stands: the replacement waits for one that does.
    if (held === "unanswered") {
        return false;
    }
    const sameFolder = live.every((session) => sameEnds(session, spec));
    if (held !== undefined && sameFolder && !held.cycled) {
        log(
            `${spec.name}: its sync session has not finished a cycle since it last connected (it is paused, reconnecting or still scanning), so what it disagrees about is not known yet; it is recreated on this build's rules once it has looked, never on a list of conflicts it has not filled in.`,
        );
        return false;
    }
    const cleared: ResidueOutcome =
        held === undefined || held.conflicts.length === 0
            ? { removed: [], standing: 0 }
            : await clearConflictResidue({ root: spec.localDir, conflicts: held.conflicts, ignores: held.ignores, log, clones });
    if (cleared.standing > 0) {
        log(
            `${spec.name}: ${plural(cleared.standing, "conflict")} still standing, so this session keeps the rules it was created with rather than being recreated on top of them — a fresh session has no record of what the two ends last agreed on, which would turn every one of those into a collision neither side can win. Settle them and this converges by itself.`,
        );
        return false;
    }
    // What was just cleared was holding deletions back, and only this session knows to carry them here: the files of a
    // repository whose clone went are still on this device until it does. Replaced on a later pass, once it has.
    if (cleared.removed.length > 0) {
        await flushSession(mutagen, spec.name);
        return false;
    }
    // The sweep below reads "absent in the sandbox" as "deleted there", true only of the folder this device has been
    // syncing with. A session moving to another folder would read everything the new one lacks as deleted, and remove
    // this device's build output for it; an empty directory pushed back there costs nothing by comparison.
    if (!sameFolder) {
        return true;
    }
    // Residue nobody has flagged yet matters here for a reason of its own: with no history to compare against, a fresh
    // session reads a directory this device holds and the sandbox does not as something to CREATE there, and pushes
    // the husk back as an empty directory in /work.
    await sweepDerivedResidue({
        exec: { run: async (command, args) => await remoteAnswer(command, args) },
        root: spec.localDir,
        remote: spec.remote,
        remoteDir: spec.remoteDir,
        ignores: spec.ignores,
        log,
    });
    return true;
};

// stdout when the command SUCCEEDED, undefined when it did not — including an empty answer from a successful run,
// which means "every path is still there" and must never be read as the failure that sweeps nothing.
const remoteAnswer = async (command: string, args: readonly string[]): Promise<string | undefined> => {
    const result = await runProcess(command, args, { timeoutMs: SWEEP_TIMEOUT_MS });
    return result.status === 0 ? result.stdout : undefined;
};

// Whether the sandbox's side answers the way this pairing reaches it, asked before a session is torn down for a
// replacement and, for a docker pairing, before any session is made: a container name outlives what runs under it, and
// one that is no longer this sandbox (a removed sandbox, a new one on the same engine) must never receive the folder.
export const transportAnswers = (pairing: Pick<Pairing, "sandboxId" | "sandboxUrl" | "transport" | "container">): (() => Promise<boolean>) => {
    const endpoint = pairingEndpoint(pairing);
    return endpoint.kind === "docker"
        ? async () => await dockerEndpointAnswers(endpoint.container, pairing.sandboxUrl)
        : async () => await sshTransportAnswers(mutagenSshPath(), endpoint.alias);
};

// The sessions to terminate for a replacement: each by its identifier, so a session of another owner that happens to
// share the name is never taken with them; by name only for a listing that carries no identifiers.
export const terminationTargets = (sessions: readonly Pick<LiveSession, "identifier">[], name: string): string[] =>
    sessions.length > 0 && sessions.every((session) => session.identifier !== undefined)
        ? sessions.flatMap((session) => session.identifier ?? [])
        : [name];

export const convergeSession = async (
    mutagen: string,
    spec: SyncSessionSpec,
    {
        log,
        answers,
        relabels,
        held,
        clones,
        listing,
    }: {
        readonly log: Log;
        readonly answers: () => Promise<boolean>;
        readonly relabels: RelabelBudget;
        readonly held: boolean;
        // The git bridge's clones in this folder, which a replacement waiting to settle may retire (ignores/residue.ts).
        readonly clones?: BridgeClones | undefined;
        readonly listing?: PassListing | undefined;
    },
): Promise<boolean> => {
    const listed = await readSessions(mutagen, spec.name, listing);
    if (listed === undefined) {
        log(`${spec.name}: Mutagen did not answer a listing, so this session is left as it is this pass. Retrying later.`);
        return false;
    }
    // A session under this name that ANOTHER owner made is never touched, and none is made beside it: two synchronizers
    // over one folder overwrite each other.
    const owner = spec.labels?.owner;
    if (owner !== undefined && listed.some((session) => ownershipOf(session.labels, owner) === "theirs")) {
        log(
            `${spec.name}: a session of this name belongs to another owner (${OWNER_LABEL} says so), so this one is neither replaced nor made beside it.`,
        );
        return false;
    }
    const sessions = await retireSurplus(mutagen, spec.name, listed, log, listing);
    if (sessions === undefined) {
        return false;
    }
    const plan = convergePlan(sessions, spec);
    if (plan === "keep") {
        return true;
    }
    // Put off rather than kept: the pairing stays pending, and a later pass with room for one takes it.
    if (plan === "relabel" && !relabels.take()) {
        return false;
    }
    if (sessions.length > 1) {
        log(`${spec.name}: ${sessions.length} sync sessions share this name, which conflict with each other; replacing them with one.`);
    }
    if (plan === "create" && spec.remote.kind === "docker" && !(await answers())) {
        log(
            `${spec.name}: ${spec.remote.container} is not running on this machine's Docker engine as this sandbox, so no file sync is made into it. Retrying later.`,
        );
        return false;
    }
    if (plan === "replace" || plan === "relabel") {
        // Never tears down a session it can't replace: `sync create` needs the sandbox to answer, so the transport is
        // probed first, and an unreachable sandbox keeps its drifted session (retried on the watcher's cadence) rather
        // than losing sync entirely.
        if (!(await answers())) {
            log(
                `${spec.name}: the sandbox is not answering, so its existing file sync is left running as it is rather than terminated for a replacement that cannot be created. Retrying later.`,
            );
            return false;
        }
        if (!(await readyForReplacement(mutagen, spec, sessions, log, clones))) {
            return false;
        }
        log(
            plan === "relabel"
                ? `${spec.name}: made before this agent labelled its sessions, and Mutagen cannot label a session that exists: recreating it with this machine's ownership labels, as ${spec.mode}. Both sides are rescanned; nothing that already matches is copied.`
                : `${spec.name}: the running sync session does not match this build's rules (its ignores, its folder, which way it syncs, or what it does with symbolic links): recreating it so they apply, as ${spec.mode}. This starts the comparison from scratch.`,
        );
        listing?.invalidate();
        await runProcess(mutagen, ["sync", "terminate", ...terminationTargets(sessions, spec.name)], { timeoutMs: MUTAGEN_CALL_TIMEOUT_MS });
    }
    // Made paused while the pairing is held, so a session made or replaced never runs for a moment it should not.
    listing?.invalidate();
    await runMutagenAsync(mutagen, mutagenCreateArgs(spec, held), log);
    return true;
};

// One ssh round trip asking whether a handful of directories still exist; generous enough for a loaded laptop, bounded
// so a hung transport cannot wedge the pass that was about to replace a session.
const SWEEP_TIMEOUT_MS = 60_000;

// THE HEAL: read this pairing's conflicts, clear the ones that are only this device's build output (or the git bridge's
// clone of a repository the sandbox deleted) standing in the way of a deletion, and ask for a cycle so the deletions it
// was blocking can land. Everything else is left exactly where it is. `autoHealOff` is the owner's switch over the
// watcher doing this unprompted, not a fallback for uncertainty — uncertainty is handled by refusing to remove, inside
// `clearConflictResidue`. `asked` is somebody pressing the button or typing the command, which the switch does not
// govern: turning off a standing habit is not withholding consent for the thing itself.
export const healDerivedConflicts = async (
    mutagen: string,
    pairing: Pairing,
    log: Log,
    asked = false,
    listing?: PassListing,
): Promise<ResidueOutcome> => {
    const idle = { removed: [], standing: 0 } as const;
    // A copy-first project never has anything removed here on the sandbox's say-so; its deletions are not carried back
    // at all, so none is ever held up by build output on this device.
    if (pairing.mode !== "sync" || pairing.localDir === undefined || syncMode(pairing) !== "two-way-safe") {
        return idle;
    }
    if (!asked && pairing.autoHealOff === true) {
        return idle;
    }
    const held = await readSessionConflicts(mutagen, sessionName(pairingKey(pairing)), listing);
    if (held === undefined || held === "unanswered" || held.conflicts.length === 0) {
        return idle;
    }
    const outcome = await clearConflictResidue({
        root: pairing.localDir,
        conflicts: held.conflicts,
        ignores: held.ignores,
        log,
        clones: bridgeClones(pairing),
    });
    if (outcome.removed.length > 0) {
        listing?.invalidate();
        await flushSession(mutagen, sessionName(pairingKey(pairing)));
    }
    return outcome;
};

// Format LiveSession[] into the LIST_TEMPLATE tokens that parseOrphanSyncNames / terminateTargetsIn read, so an orphan
// sweep can reuse a pass's already-fetched sync listing with zero extra Mutagen spawns.
const formatListedLines = (sessions: readonly LiveSession[]): string =>
    sessions
        .filter((session) => session.name !== undefined)
        .map((session) => `${session.name}@${session.labels?.[OWNER_LABEL] ?? ""}@${session.identifier ?? ""}`)
        .join(" ");

// Sweeps file-sync and forward sessions no pairing claims any more, so an unpaired sandbox stops being dialled
// and releases its ports, and a state copy nobody asked for ends (wantedSessionNames). Must never fire merely because
// another sandbox was added. Acts only on this agent's own sessions (OWNER_LABEL, or unlabelled under its prefix), never
// on one labelled with another owner, and on nothing at all when Mutagen did not answer the listing: an unanswered
// listing is not an empty one. (2026-10-05) Run every few passes rather than only at the watcher's start, setup and a
// revocation, so a leftover from any other path (a pairing edited away, a crash between two writes) is gone within a
// minute instead of at the next restart.
export const retireOrphanSessions = async (
    mutagen: string,
    pairings: readonly Pairing[],
    log: Log,
    owner: string = sessionOwner(),
    {
        syncListing,
        forwardListing,
    }: { readonly syncListing?: PassListing | undefined; readonly forwardListing?: (() => Promise<string | undefined>) | undefined } = {},
): Promise<void> => {
    const listedSync =
        syncListing !== undefined
            ? await syncListing.read().then((all) => (all === undefined ? undefined : formatListedLines(all)))
            : await listSessionNames(mutagen, "sync");
    const sessions =
        listedSync === undefined
            ? []
            : parseOrphanSyncNames(
                  listedSync,
                  pairings.flatMap((pairing) => wantedSessionNames(pairing)),
                  owner,
              );
    const stateNames = new Set(pairings.map((pairing) => stateSessionName(pairingKey(pairing))));
    const copies = sessions.filter((name) => stateNames.has(name)).length;
    if (listedSync !== undefined && sessions.length > 0) {
        syncListing?.invalidate();
        await runProcess(mutagen, ["sync", "terminate", ...terminateTargetsIn(listedSync, sessions, SESSION_PREFIX, owner)], {
            timeoutMs: MUTAGEN_CALL_TIMEOUT_MS,
        });
        if (copies > 0) {
            log(
                `stopped copying the own state of ${plural(copies, "sandbox")}, which nobody has turned on there; what was copied before stays in its folder.`,
            );
        }
        if (sessions.length > copies) {
            log(`retired ${plural(sessions.length - copies, "file-sync session")} belonging to sandboxes this machine no longer pairs.`);
        }
    }
    const listedForwards = forwardListing !== undefined ? await forwardListing() : await listSessionNames(mutagen, "forward");
    const forwards =
        listedForwards === undefined
            ? []
            : parseOrphanForwardNames(
                  listedForwards,
                  pairings.map((pairing) => pairing.sandboxId),
                  owner,
              );
    if (listedForwards !== undefined && forwards.length > 0) {
        await runProcess(mutagen, ["forward", "terminate", ...terminateTargetsIn(listedForwards, forwards, FORWARD_PREFIX, owner)], {
            timeoutMs: MUTAGEN_CALL_TIMEOUT_MS,
        });
        log(`released ${plural(forwards.length, "port forward")} left holding localhost for sandboxes this machine no longer pairs.`);
    }
};

// Runs without blocking, for anything that dials a sandbox (sync/forward create): the watcher serves the SSH
// transport those commands ride, so a blocking spawn would deadlock it (exec.ts). Throws on failure like its blocking
// twin.
export const runMutagenAsync = async (mutagen: string, args: readonly string[], log: Log): Promise<void> => {
    const result = await runProcess(mutagen, args, { timeoutMs: MUTAGEN_CREATE_TIMEOUT_MS });
    const said = `${result.stdout}${result.stderr}`.trim();
    if (result.status === 0) {
        return;
    }
    const plain = mutagenFailureSaid(mutagen, result.spawnCode, said);
    if (plain !== undefined) {
        throw new Error(plain);
    }
    if (said !== "") {
        log(`  mutagen: ${said.split("\n").join(" / ")}`);
    }
    throw new Error(`mutagen ${args[0] ?? ""} exited with code ${result.status}`);
};

// The archive of agents Mutagen installs in each sandbox it syncs with, which it looks for beside its own executable.
export const AGENT_BUNDLE = "mutagen-agents.tar.gz";

// Mutagen 0.18's agent lookup words a missing bundle only so; an unmatched wording falls back to its own output and exit code
const BUNDLE_MISSING = /unable to locate agent bundle/i;

/**
 * (2026-11-20, intentic#49) THE FAILURES A PERSON CAN ACT ON, IN THEIR WORDS. A Windows PC whose antivirus removed
 * Mutagen's agent bundle logged a wall of Mutagen's own output and then "preparing its file sync failed: mutagen sync
 * exited with code 1", for every pass, and nothing said what was wrong or what to do. A missing bundle is now said as
 * such; the watcher fetches it again on its next pass (mutagen-binary.ts repairAgentBundle). A Mutagen the PC would not
 * start is said as the refusal it is. Undefined for every other failure, which keeps Mutagen's own words. Pure.
 */
export const mutagenFailureSaid = (mutagen: string, spawnCode: string | undefined, said: string): string | undefined => {
    if (deniedByThePc(spawnCode)) {
        return `this device refused to start ${mutagen}. ${allowNote("start", mutagen)}`;
    }
    if (BUNDLE_MISSING.test(said)) {
        const bundle = join(dirname(mutagen), AGENT_BUNDLE);
        return `Mutagen's agent bundle ${bundle} is missing, so it cannot install its agent in the sandbox. This agent fetches it again on its next pass; if it keeps disappearing: ${allowNote("removed", bundle)}`;
    }
    return undefined;
};

// Runs a mutagen subcommand, inheriting stdio, throwing on failure. One-shot CLI commands only, never the
// resident watcher. Left on spawnSync, which ends only Mutagen itself at the deadline: its output is the person's
// terminal, so nothing it leaves behind can hold a pipe open, and a process group of its own would take it out of
// reach of their Ctrl-C.
export const runMutagen = (mutagen: string, args: string[]): SpawnSyncReturns<Buffer> => {
    const result = spawnSync(mutagen, args, { stdio: "inherit", windowsHide: true, timeout: MUTAGEN_CREATE_TIMEOUT_MS, env: mutagenEnv() });
    if (result.error !== undefined) {
        throw result.error;
    }
    if (result.status !== 0) {
        throw new Error(`mutagen ${args[0] ?? ""} exited with code ${result.status}`);
    }
    return result;
};

// The Windows Run value older builds wrote to start Mutagen's daemon at sign-in (through the launch stub, so no console
// flashed). Retired (2026-10-18): it started `mutagen daemon start` with nothing to say which data directory, so it
// brought back the shared daemon this agent has moved off (mutagen-move.ts), and it is not needed: every session rides
// the transport the resident agent holds (tunnel.ts), and that agent, itself started at sign-in, starts the daemon as
// its watcher starts. Taken away wherever it is found (upkeep/login.ts, mutagen-move.ts, `sync uninstall`).
export const MUTAGEN_RUN_VALUE = "IntenticMutagenDaemon";
