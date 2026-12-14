import { join } from "node:path";
import type { Logger } from "pino";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { BackupDestination, BackupStatus, PullRequestRef, RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import type { Rule, SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { ActivityStore } from "../../../activity/activity-store.js";
import { opt } from "../../../opt.js";
import { standing } from "../../../rules/rules.js";
import { publishRuntimeChange } from "../../../seams/runtime-feed.js";
import { gitDirOf } from "../../../store/git/git-dir.js";
import { currentRepos } from "../../../workspace/watch/repo-watch.js";
import type { PushRuns } from "../../ops/push-run.js";
import { readPosition, stateOf } from "./backup-position.js";
import { createProblemBook, type ProblemBook } from "./backup-problems.js";
import { type DestinationWriter, type PullRequestOpener, reviewPosition } from "./backup-review.js";
import { BACKOFF_CAP_MS, BACKOFF_FLOOR_MS, type BackupPosition, QUIET_MS, settingsKey, WARMUP_MS } from "./backup-schedule.js";
import type { BackupGate, BackupSendDeps } from "./backup-send.js";
import type { RepoFollow } from "../follow-origin.js";

// The backup engine's shared state and its reading half (backup-status.ts assembles it): what it was built with, what
// it remembers per repository, and the status a person reads. The deciding half is backup-decide.ts, the feeds
// (settled pushes, following the remote) backup-feeds.ts.

// The back-up rule's built-in (conversations/land/settle/push-landed.ts); its standing makes a hands-on sandbox
// `automatic`, at the rule's moment.
export const BACKUP_BUILTIN = "push-landed";

const pushRuleStands = (rules: readonly Rule[]): boolean =>
    standing(rules, "agent.landed").some((rule) => rule.action.kind === "builtin" && rule.action.name === BACKUP_BUILTIN);

/** Whether this sandbox backs up by itself: hands-off, or the back-up rule standing. */
const backsUpByItself = (settings: Pick<SandboxSettings, "mode" | "rules">): boolean =>
    settings.mode === "hands-off" || pushRuleStands(settings.rules);

export interface BackupTiming {
    readonly quietMs: number;
    readonly warmupMs: number;
    readonly backoffFloorMs: number;
    readonly backoffCapMs: number;
}

export interface BackupDeps {
    readonly workspace: { readonly root: string };
    // The main-tree checkout of a repository id (`root` is the workspace itself).
    readonly mainDir?: (repo: string) => string;
    // The repositories of the main tree; absent, `root` when it is one and every repository found under it.
    readonly repos?: () => Promise<readonly string[]>;
    readonly settings: () => Promise<SandboxSettings>;
    readonly pushRuns: PushRuns;
    readonly activity: Pick<ActivityStore, "append">;
    readonly logger: Logger;
    // Saves the main tree's unsaved remainder as a version where the version rule stands (version-landed.ts
    // versionMainTree); absent, Back up now sends what is already saved.
    readonly save?: (repos: readonly string[]) => Promise<readonly string[]>;
    // Where a checkout's branch stands; `fresh` reads git afresh rather than off the checkout feed's last reading, for a
    // decision that must see the commit that asked for it.
    readonly position?: (dir: string, fresh?: boolean) => Promise<BackupPosition>;
    // Calls its listener with the repositories whose refs moved; absent, the daemon's ref watch (ref-watch.ts).
    readonly refs?: (listener: (repos: readonly string[]) => void) => () => void;
    // Calls its listener on every settings write and hand edit; absent, nothing re-decides on a settings change.
    readonly settingsChanges?: (listener: () => void) => () => void;
    // Opens or finds a review branch's pull request on its host (forge/pull-requests.ts, as the boot wires it); absent,
    // the host's page that opens one (backup-review.ts compareRef).
    readonly pullRequests?: PullRequestOpener;
    // Writes settings `backupDestination` through the settings store (backup-feeds.ts switches it by itself on a
    // protected branch while hands-off); absent, it is never switched by itself.
    readonly setDestination?: DestinationWriter;
    readonly publish?: () => void;
    readonly timing?: Partial<BackupTiming>;
    readonly now?: () => number;
}

/** What the engine remembers about one repository besides its problem. */
export interface RepoRecord {
    lastBackedUpAt?: number;
    // The quiet wait, armed by a ref move while hands-off.
    quiet?: ReturnType<typeof setTimeout>;
    // A retryable problem's wait, and when it runs out.
    retry?: { readonly timer: ReturnType<typeof setTimeout>; readonly at: number };
    // Retryable problems met in a row, for the backoff.
    failures: number;
    // Presses being saved and sent (Backup.now).
    pressing: number;
    // What the last round of following the remote met here.
    lastFollow?: RepoFollow["outcome"]["status"];
    // With the pull-request destination: the review branch's pull request as last found (backup-pull-request.ts).
    pullRequest?: PullRequestRef;
    // The tail of the pull request's reads, one at a time.
    reviewing?: Promise<void>;
    // The tail of every decision for this repository, so two triggers never decide on one position at once.
    chain: Promise<unknown>;
}

export interface Engine {
    readonly deps: BackupDeps;
    readonly timing: BackupTiming;
    readonly clock: () => number;
    readonly mainDir: (repo: string) => string;
    readonly listRepos: () => Promise<readonly string[]>;
    readonly position: (dir: string, fresh?: boolean) => Promise<BackupPosition>;
    readonly publish: () => void;
    readonly problems: ProblemBook;
    readonly records: Map<string, RepoRecord>;
    readonly gates: BackupGate[];
    // backupAllow's `through` per repository, which every gate reads (BackupGateContext.allowedThrough).
    readonly allowances: Map<string, string>;
    // What each repository's status last read as, so a ref move that changes nothing a person reads publishes nothing.
    readonly seen: Map<string, string>;
    stopped: boolean;
    // How Back up now saves the main tree first (BackupDeps.save, or what Backup.start was wired with).
    save?: ((repos: readonly string[]) => Promise<readonly string[]>) | undefined;
    // How a pull request is opened, and how the destination is written (BackupDeps, or what Backup.start was wired with).
    pullRequests?: PullRequestOpener | undefined;
    setDestination?: DestinationWriter | undefined;
    // Whether this run of the daemon already switched the destination by itself: once, so a person who switched it back
    // is not overruled by the next refusal.
    switchedToReview: boolean;
    // The settings key the last look decided by, so a write that moves nothing backing up reads decides nothing.
    lastKey?: string;
}

// A runner of its own, so the checkout feed keeps none of its readings (git/feed/checkout-feed.ts readOnFeed): a
// decision right after a commit must not read the count from before it.
const freshGit: GitRunner = (dir, args, env) => defaultGit(dir, args, env);

const defaultRepos = async (root: string): Promise<string[]> => {
    const found = await currentRepos(root);
    return (await gitDirOf(root)) === undefined ? [...found] : ["root", ...found];
};

export const createEngine = (deps: BackupDeps): Engine => {
    const clock = deps.now ?? Date.now;
    const publish = deps.publish ?? (() => publishRuntimeChange("backup"));
    // Read per call: the daemon's deps are its services, finished after this is built (backup-status.ts daemonBackup).
    const root = (): string => deps.workspace.root;
    return {
        deps,
        timing: {
            quietMs: deps.timing?.quietMs ?? QUIET_MS,
            warmupMs: deps.timing?.warmupMs ?? WARMUP_MS,
            backoffFloorMs: deps.timing?.backoffFloorMs ?? BACKOFF_FLOOR_MS,
            backoffCapMs: deps.timing?.backoffCapMs ?? BACKOFF_CAP_MS,
        },
        clock,
        mainDir: deps.mainDir ?? ((repo) => (repo === "root" ? root() : join(root(), repo))),
        listRepos: deps.repos ?? (() => defaultRepos(root())),
        position: deps.position ?? ((dir, fresh = false) => readPosition(dir, fresh ? freshGit : defaultGit)),
        publish,
        problems: createProblemBook({
            get logger() {
                return deps.logger;
            },
            publish,
            now: clock,
        }),
        records: new Map(),
        gates: [],
        allowances: new Map(),
        seen: new Map(),
        stopped: false,
        save: deps.save,
        pullRequests: deps.pullRequests,
        setDestination: deps.setDestination,
        switchedToReview: false,
    };
};

export const recordOf = (engine: Engine, repo: string): RepoRecord => {
    let found = engine.records.get(repo);
    if (found === undefined) {
        found = { failures: 0, pressing: 0, chain: Promise.resolve() };
        engine.records.set(repo, found);
    }
    return found;
};

/** The settings as backing up reads them: whether it runs hands-off, and the key a held problem compares. */
export const situationOf = async (engine: Engine): Promise<{ settings: SandboxSettings; handsOff: boolean; key: string }> => {
    const settings = await engine.deps.settings();
    return { settings, handsOff: settings.mode === "hands-off", key: settingsKey(settings, backsUpByItself(settings)) };
};

/** Problems the position shows are over: nothing left to send, or a HEAD no longer detached (or no longer hands-off). */
export const reconcile = (engine: Engine, repo: string, at: BackupPosition, handsOff: boolean): void => {
    const held = engine.problems.standing(repo);
    if (held === undefined) {
        return;
    }
    const nothingToSend = at.upstream !== undefined && at.ahead === 0;
    // A clash following met stands while the remote has what it could not bring in (`behind`), even with everything
    // saved here on a review branch: only following clears it then (backup-feeds.ts followed).
    const clashOver = held.source === "follow" && at.behind === 0;
    if (nothingToSend && (held.source === "push" || held.source === "gate" || clashOver)) {
        engine.problems.clear(repo);
    } else if (held.source === "position" && (!at.detached || !handsOff)) {
        engine.problems.clear(repo);
    }
};

/**
 * Where a checkout's branch stands as the destination counts it: against the branch it tracks, or with the pull-request
 * destination against the tracked branch and the review branch together, so a branch whose review branch has everything
 * reads as backed up (backup-review.ts reviewPosition).
 */
export const placed = async (engine: Engine, dir: string, destination: BackupDestination, fresh = false): Promise<BackupPosition> => {
    const at = await engine.position(dir, fresh);
    return destination === "pull-request" ? reviewPosition(dir, at, fresh ? freshGit : defaultGit) : at;
};

const repoBackup = async (engine: Engine, repo: string, settings: SandboxSettings): Promise<RepoBackup> => {
    const handsOff = settings.mode === "hands-off";
    const at = await placed(engine, engine.mainDir(repo), settings.backupDestination);
    reconcile(engine, repo, at, handsOff);
    const rec = recordOf(engine, repo);
    const problem = engine.problems.standing(repo)?.problem;
    const entry: RepoBackup = {
        repo,
        state: stateOf({
            position: at,
            handsOff,
            sending: engine.deps.pushRuns.state(repo).status === "running",
            problem: problem !== undefined,
            pending: rec.quiet !== undefined || rec.pressing > 0,
            pressed: rec.pressing > 0,
        }),
        ...opt("branch", at.branch),
        ...opt("remote", at.remote),
        ...opt("upstream", at.upstream),
        ...opt("head", at.head),
        ahead: at.ahead,
        behind: at.behind,
        destination: settings.backupDestination,
        ...opt("pullRequest", settings.backupDestination === "pull-request" ? rec.pullRequest : undefined),
        ...opt("lastBackedUpAt", rec.lastBackedUpAt),
        ...opt("problem", problem),
    };
    engine.seen.set(repo, JSON.stringify(entry));
    return entry;
};

export const statusOf = async (engine: Engine): Promise<BackupStatus> => {
    const settings = await engine.deps.settings();
    const repos = await engine.listRepos();
    return { automatic: backsUpByItself(settings), repos: await Promise.all(repos.map((repo) => repoBackup(engine, repo, settings))) };
};

/** Re-reads one repository, and tells the editors when what they read moved. Never throws: a failed read is the log's. */
export const touch = (engine: Engine, repo: string): void => {
    const before = engine.seen.get(repo);
    void (async () => {
        const entry = await repoBackup(engine, repo, await engine.deps.settings());
        if (JSON.stringify(entry) !== before) {
            engine.publish();
        }
    })().catch((error: Error) => engine.deps.logger.warn({ err: error, repo }, "backup: reading the status failed"));
};

/** What the one send function needs, as the settings stand. */
export const sendDepsOf = (engine: Engine, settings: SandboxSettings): BackupSendDeps => ({
    pushRuns: engine.deps.pushRuns,
    gates: () => [...engine.gates],
    allowedThrough: (repo) => engine.allowances.get(repo),
    destination: settings.backupDestination,
});
