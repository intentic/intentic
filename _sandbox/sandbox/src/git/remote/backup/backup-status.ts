import type { BackupProblem, BackupStatus } from "@intentic/sandbox-contract/schemas/git/backup";
import type { Services } from "../../../composition.js";
import type { PushRuns, PushStartOptions } from "../../ops/push-run.js";
import { bootLook, cancelRetry, type ConsiderOutcome, consider, pressNow, pushPressed, refsMoved, settingsMoved } from "./backup-decide.js";
import { type BackupDeps, createEngine, type Engine, recordOf, situationOf, statusOf } from "./backup-engine.js";
import { followed, settled } from "./backup-feeds.js";
import type { BackupProblemEvent } from "./backup-problems.js";
import type { DestinationWriter, PullRequestOpener } from "./backup-review.js";
import type { BackupGate, BackupSendOutcome } from "./backup-send.js";
import type { RepoFollow } from "../follow-origin.js";
import { subscribeRefChanges } from "../ref-watch.js";

/* WHETHER THE WORK IS BACKED UP, per repository of the main tree (schemas/git/backup.ts), and the sends that make it so.

   The status is read, not stored: each answer is the branch's position as the Changes scan reads it (backup-position.ts)
   plus what this engine remembers since the daemon started: the problem the last attempt met (backup-problems.ts), when
   a push last went, and the sends on their way. A restart attempts again and finds a problem again.

   What feeds it (backup-feeds.ts, backup-decide.ts):
   - every settled push of the main tree (push-run.ts onSettled), pressed or started here: a push that went clears the
     problem, one refused becomes a problem of the kind its words read as (schemas/git/backup-problem.ts)
   - following the remote (follow-origin.ts onRound, through `followed`): a clash becomes `remote-clash`, told once on
     the activity feed; a fetch the remote refused for its credential becomes `auth` when no push has said so; a merge
     in, or a remote reachable again, sends at once
   - the gates (backup-send.ts), which may hold a send as a problem of their own
   - ref moves (ref-watch.ts), settings changes and the boot, which decide sends (backup-schedule.ts decideSend)

   Every send goes through one function (backup-send.ts sendBackup), the branch it tracks or, with settings
   `backupDestination: "pull-request"`, its review branch with a pull request into the tracked one (backup-review.ts,
   backup-pull-request.ts). A hands-off sandbox switches to the pull request by itself the first time a branch refuses
   anything else (backup-feeds.ts).
   The seams for what builds on this are on `Backup` below: `registerGate` and `allowedThrough` for the secret check,
   `onProblem`, `onCleared`, `problem` and the marks (`markFixing`, `unmarkFixing`, `markHandedOver`) for handing a
   problem to an agent (conversations/land/settle/backup-handover.ts). */

export { BACKUP_BUILTIN } from "./backup-engine.js";
export type { BackupProblemEvent } from "./backup-problems.js";

export interface Backup {
    /** Every repository of the main tree as it stands now. */
    readonly status: () => Promise<BackupStatus>;
    /**
     * Back up now: saves the main tree's unsaved remainder as a version where the version rule stands, then sends each
     * repository (every one, or those named) without the quiet wait or the backoff, but through the gates. Answers at once
     * with the status; the named repositories read `waiting` until their sends start.
     */
    readonly now: (repos?: readonly string[], by?: { readonly email: string }) => Promise<BackupStatus>;
    /**
     * SEAM, the allowance: "it is not a secret". Records `through` for the repository, which every gate reads off its
     * context (BackupGateContext.allowedThrough), then sends it as a press.
     */
    readonly allow: (repo: string, through: string, by?: { readonly email: string }) => void;
    /** The commit a person let through for this repository (`allow`), when they did. */
    readonly allowedThrough: (repo: string) => string | undefined;
    /**
     * The Push button on the main tree: while hands-off through the gates (sendBackup), otherwise straight to the push
     * run, as it always was. Answers `held` with the gate's problem when one holds it.
     */
    readonly push: (repo: string, dir: string, options: PushStartOptions) => Promise<BackupSendOutcome>;
    /** The back-up rule's moment, right after a land's commit (conversations/land/settle/push-landed.ts). */
    readonly landed: (repo: string) => Promise<ConsiderOutcome>;
    /** What a round of following the remote met (follow-origin.ts OriginFollowDeps.onRound). */
    readonly followed: (results: readonly RepoFollow[]) => void;
    /**
     * SEAM for the secret check, and any other check: a gate is asked before every automatic push and every push while
     * hands-off, in the order registered; the first problem one answers holds the push and stands as the repository's
     * problem. Answers the unregister.
     */
    readonly registerGate: (gate: BackupGate) => () => void;
    /**
     * SEAM for handing problems to an agent: called once per NEW problem (another kind, or other words, than the one
     * standing), never on a repeat of the standing one. Answers the unsubscribe.
     */
    readonly onProblem: (listener: (event: BackupProblemEvent) => void) => () => void;
    /**
     * SEAM, the hand-over's bookkeeping: the conversation now working on the repository's standing problem. Marks it
     * `handedOver` for good (each problem is handed over once; met again, it waits for a person) and `fixing` until
     * unmarked. False when no problem stands.
     */
    readonly markFixing: (repo: string, conversation: string) => boolean;
    /** The conversation stopped working on it (finished, gave up, was stopped); `handedOver` stays. */
    readonly unmarkFixing: (repo: string) => void;
    /**
     * SEAM, the hand-over's bookkeeping across a restart: the standing problem's one hand-over was spent before (on this
     * problem as an earlier boot met it), and nobody works on it now. False when no problem stands.
     */
    readonly markHandedOver: (repo: string) => boolean;
    /** The problem standing on one repository now, as the status would show it; nothing is read from git. */
    readonly problem: (repo: string) => BackupProblem | undefined;
    /** SEAM for the hand-over: told each repository whose standing problem is over (a push went, nothing left to send). Answers the unsubscribe. */
    readonly onCleared: (listener: (repo: string) => void) => () => void;
    /**
     * Starts hearing ref moves and settings changes, and looks at every repository once boot has warmed up. `wiring` is
     * what the daemon's boot hands in from above the git layer (bootstrap/boot-schedulers.ts): how Back up now saves the
     * main tree, and where settings changes are heard.
     */
    readonly start: (wiring?: BackupWiring) => void;
    readonly stop: () => void;
}

/** What the daemon hands the engine from above the git layer when it starts it. */
export interface BackupWiring {
    // Saves the main tree's unsaved remainder where the version rule stands (version-landed.ts versionMainTree).
    readonly save?: (repos: readonly string[]) => Promise<readonly string[]>;
    // Calls its listener on every settings write and hand edit (settings-store.ts onSettingsFileChange).
    readonly settingsChanges?: (listener: () => void) => () => void;
    // Opens or finds a review branch's pull request with the owner's connected account (forge/pull-requests.ts).
    readonly pullRequests?: PullRequestOpener;
    // Writes settings `backupDestination` through the settings store, committed as a page's own write.
    readonly setDestination?: DestinationWriter;
}

const warn = (engine: Engine, what: string) => (error: Error) => engine.deps.logger.warn({ err: error }, `backup: ${what} failed`);

// Hears ref moves (only the main line's: a batch of conversations' own refs moves nothing backed up), settings
// changes and the boot's first look; answers the stops.
const startHearing = (engine: Engine, wiring: BackupWiring): (() => void)[] => {
    const { deps } = engine;
    const refs = deps.refs ?? ((listener) => subscribeRefChanges((repos, conversations) => conversations === undefined && listener(repos)));
    const stops = [refs((repos) => void refsMoved(engine, repos).catch(warn(engine, "hearing a ref move")))];
    const settingsChanges = wiring.settingsChanges ?? deps.settingsChanges;
    if (settingsChanges !== undefined) {
        stops.push(settingsChanges(() => void settingsMoved(engine).catch(warn(engine, "hearing a settings change"))));
    }
    // The settings as they stand now are no change: only a write that moves what backing up reads decides anything.
    void situationOf(engine)
        .then(({ key }) => {
            engine.lastKey ??= key;
        })
        .catch(warn(engine, "reading the settings"));
    const warm = setTimeout(() => void bootLook(engine).catch(warn(engine, "the first look after boot")), engine.timing.warmupMs);
    stops.push(() => clearTimeout(warm));
    return stops;
};

const stopWaits = (engine: Engine): void => {
    for (const rec of engine.records.values()) {
        if (rec.quiet !== undefined) {
            clearTimeout(rec.quiet);
            delete rec.quiet;
        }
        cancelRetry(rec);
    }
};

export const createBackup = (deps: BackupDeps): Backup => {
    const engine = createEngine(deps);
    let hearing: (() => void)[] = [];
    // Heard from construction, not from `start`: a push pressed before boot finished still reaches the status.
    const unsettled = deps.pushRuns.onSettled((run) => void settled(engine, run).catch(warn(engine, "reading a settled push")));
    return {
        status: () => statusOf(engine),
        now: async (repos, by) => {
            const named = repos ?? (await engine.listRepos());
            for (const repo of named) {
                recordOf(engine, repo).pressing += 1;
            }
            const answer = await statusOf(engine);
            void pressNow(engine, named, by);
            return answer;
        },
        allow: (repo, through, by) => {
            engine.allowances.set(repo, through);
            consider(engine, repo, "press", by).catch(warn(engine, "sending what was allowed"));
        },
        allowedThrough: (repo) => engine.allowances.get(repo),
        push: (repo, dir, options) => pushPressed(engine, repo, dir, options),
        landed: (repo) => consider(engine, repo, "landed"),
        followed: (results) => {
            for (const result of results) {
                void followed(engine, result).catch(warn(engine, "reading what following met"));
            }
        },
        registerGate: (gate) => {
            engine.gates.push(gate);
            return () => {
                const at = engine.gates.indexOf(gate);
                if (at !== -1) {
                    engine.gates.splice(at, 1);
                }
            };
        },
        onProblem: (listener) => engine.problems.onProblem(listener),
        markFixing: (repo, conversation) => engine.problems.markFixing(repo, conversation),
        unmarkFixing: (repo) => engine.problems.unmarkFixing(repo),
        markHandedOver: (repo) => engine.problems.markHandedOver(repo),
        problem: (repo) => engine.problems.standing(repo)?.problem,
        onCleared: (listener) => engine.problems.onCleared(listener),
        start: (wiring = {}) => {
            engine.stopped = false;
            engine.save = wiring.save ?? engine.save;
            engine.pullRequests = wiring.pullRequests ?? engine.pullRequests;
            engine.setDestination = wiring.setDestination ?? engine.setDestination;
            hearing.push(...startHearing(engine, wiring));
        },
        stop: () => {
            engine.stopped = true;
            for (const stop of [...hearing.splice(0), unsettled]) {
                stop();
            }
            hearing = [];
            stopWaits(engine);
        },
    };
};

type DaemonBackupServices = Pick<Services, "workspace" | "agentWorktrees" | "sandboxSettings" | "activity" | "logger">;

// The daemon's own engine (GitSlice.backup), composed before the services it reads: each is fetched through `whole`
// per call, as the push runs it shares are (push-run.ts daemonPushRuns). What lives above the git layer (saving the
// main tree, hearing settings changes) is wired in by the boot (Backup.start).
export const daemonBackup = (whole: () => DaemonBackupServices, pushRuns: PushRuns): Backup =>
    createBackup({
        get workspace() {
            return whole().workspace;
        },
        mainDir: (repo) => whole().agentWorktrees.mainDir(repo),
        settings: () => whole().sandboxSettings.get(),
        pushRuns,
        get activity() {
            return whole().activity;
        },
        get logger() {
            return whole().logger;
        },
    });
