import { Delayer, serialLock } from "@intentic/base/async";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { freshness } from "@intentic/base/held";
import {
    type FileDiff,
    type Snapshot,
    type SnapshotChange,
    SnapshotTriggerSchema,
    type SnapshotTrigger,
} from "@intentic/sandbox-contract/schemas/history";
import { MAX_FILE_DIFF_BYTES, partialDiff } from "../git/changes/diff-partial.js";
import { checkoutGeneration } from "../git/feed/checkout-feed.js";
import { AGENT_GIT_AUTHOR } from "../git-identity.js";
import { discoverRepos } from "../workspace/layout/repo-discovery.js";
import { COMMON_EXCLUDES, EMPTY_TREE, repoGitDir, syncRootExcludes } from "../workspace/layout/git-layout.js";
import { createGitDirReaper } from "./git-dir-reaper.js";
import { hidesFromTheFeed, largeFilesConfig, leaveOutOfSnapshot } from "./large-files.js";
import { collectScopes, cutScopes, retentionBases } from "./restore-point-retention.js";
import { defaultRunner, type HistoryGitRunner, type WorkspaceHistoryOptions } from "./history-git.js";
import { bareIn, sanitizeLabel, type Scope, type ScopeCommit, scopeNamer } from "./history-scopes.js";
import { createScopeHeads, snapshotIndex } from "./scope-heads.js";

export type { HistoryGitRunner, WorkspaceHistoryOptions } from "./history-git.js";

// Daemon-owned workspace history: each scope (/work root or a discovered repo) gets a bare git dir under
// <historyRoot>/scopes via a private index; the agent's repos, branches and HEAD are never touched. The timeline shows
// only turn/user/pre-restore/restore snapshots; a checkpoint diffs against the previous visible one, not its raw
// parent.

// The least time between two hidden safety sweeps: a change reported sooner after the last one waits out the rest.
const SNAPSHOT_INTERVAL_MS = 60_000;
// Trailing debounce for user-write pings; coalesces a multi-file drop into one snapshot.
const USER_WRITE_DEBOUNCE_MS = 2_000;
// How long the history index stands with no snapshot or restore of this daemon's to invalidate it: a scope's log moved
// by anything else (another process on the history repo) shows within this.
const INDEX_MAX_MS = 60_000;
// How long a sweep takes an unmoved change count for an untouched checkout where the project's own exclude file hides files
// from the count that its snapshots record.
const HIDDEN_WRITES_MAX_MS = 10 * 60_000;
// The triggers that surface as timeline checkpoints; "interval" captures are hidden safety sweeps.
const VISIBLE_TRIGGERS: ReadonlySet<SnapshotTrigger> = new Set(["turn", "user", "pre-restore", "restore"]);

// Tells its listener something in the workspace may have changed; returns how to stop listening.
export type ChangeFeed = (changed: () => void) => () => void;

export interface WorkspaceHistory {
    // A sweep at start, then one after each change the feed reports, at most one a SNAPSHOT_INTERVAL_MS: a quiet workspace
    // is never swept (2026-12-07: a minute's interval woke to find nothing changed).
    readonly start: (changes: ChangeFeed) => void;
    readonly stop: () => void;
    // Returns the snapshot id, or undefined if nothing changed; a label becomes the checkpoint's timeline title.
    readonly snapshot: (trigger: SnapshotTrigger, label?: string) => Promise<string | undefined>;
    // Ping from a user write route; trailing-debounced into one snapshot("user") per user gesture.
    readonly notifyUserWrite: () => void;
    readonly list: () => Promise<Snapshot[]>;
    // undefined means an unknown snapshot id (mapped to NOT_FOUND by routes); otherwise what changed vs the parent.
    readonly diff: (id: string) => Promise<SnapshotChange[] | undefined>;
    readonly fileDiff: (id: string, scope: string, path: string) => Promise<FileDiff | undefined>;
    // Bare repo dir + rev-spec for a diff side's raw bytes (images fileDiff can't ship); undefined if unknown.
    readonly fileBlob: (id: string, scope: string, path: string, side: "before" | "after") => Promise<{ dir: string; spec: string } | undefined>;
    readonly restore: (id: string) => Promise<boolean>;
    // Deletes every restore point taken before `before` (epoch ms) so its content leaves the disk; returns how many
    // snapshot commits it removed. Restores of the points it keeps work as before (see restore-point-retention.ts). The
    // cut holds the history lock; the gc that frees the disk runs after it, beside snapshots.
    readonly prune: (before: number) => Promise<number>;
}

// Env for every worktree-touching command; the private index keeps the agent's repos untouched and repeat scans
// stat-only. cwd must be the worktree.
const scopeEnv = (scope: Scope): Record<string, string> => ({
    GIT_DIR: scope.gitDir,
    GIT_WORK_TREE: scope.worktree,
    GIT_INDEX_FILE: snapshotIndex(scope),
});

// One side of a checkpoint's file diff, as fileAt reports it.
interface CheckpointSide {
    readonly content?: string;
    readonly binary?: boolean;
    readonly bytes?: number;
}

// True when a side is present, not binary, but has no content: sized but over the cap to read; its diff ships as a
// patch of the changed regions instead of two whole sides.
const overCap = (side: CheckpointSide | undefined): boolean =>
    side !== undefined && side.bytes !== undefined && side.content === undefined && side.binary !== true;

// The hidden safety sweeps: one at start, since boot knows nothing, then one after each change the feed reports, a burst
// of them one a SNAPSHOT_INTERVAL_MS at most. An idle sweep is twenty-odd git processes that find nothing, so a quiet
// workspace is never swept (2026-12-07: a minute's interval woke to find nothing changed). A sweep that failed is owed
// again, as a change is. Answers the stop.
const changeSweeps = (changes: ChangeFeed, sweep: () => Promise<void>, failed: (error: Error) => void): (() => void) => {
    let lastSweep = Number.NEGATIVE_INFINITY;
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const run = (): void => {
        timer = undefined;
        lastSweep = Date.now();
        void sweep().catch((error: Error) => {
            failed(error);
            changed();
        });
    };
    function changed(): void {
        if (timer !== undefined || stopped) {
            return;
        }
        timer = setTimeout(run, Math.max(0, lastSweep + SNAPSHOT_INTERVAL_MS - Date.now()));
        timer.unref();
    }
    const unsubscribe = changes(changed);
    run();
    return () => {
        stopped = true;
        unsubscribe();
        clearTimeout(timer);
    };
};

export const createWorkspaceHistory = (
    options: WorkspaceHistoryOptions,
    git: HistoryGitRunner = defaultRunner,
): WorkspaceHistory => {
    const { workspace, historyRoot, logger } = options;
    const scopesRoot = join(historyRoot, "scopes");

    const scopeOf = scopeNamer(scopesRoot, workspace);
    const bare = bareIn(historyRoot);

    const ensureScope = async (scope: Scope): Promise<void> => {
        if (await pathExists(scope.gitDir)) {
            return;
        }
        await git(["init", "--bare", "-q", "--initial-branch=main", scope.gitDir], { cwd: historyRoot, env: {} });
        // Root's list is re-derived later from the live repo set; this only ensures the file exists before add -A.
        await writeFile(join(scope.gitDir, "info", "exclude"), `${COMMON_EXCLUDES.join("\n")}\n`);
    };

    // Rewrite the --separate-git-dir pointer file if the agent deleted it ("root" heals the /work repo's).
    const healGitPointer = async (scope: Scope): Promise<void> => {
        if (await pathExists(join(scope.worktree, ".git"))) {
            return;
        }
        const realGitDir = repoGitDir(historyRoot, scope.name);
        if (await pathExists(realGitDir)) {
            await writeFile(join(scope.worktree, ".git"), `gitdir: ${realGitDir}\n`);
        }
    };

    // Heals deleted pointers and reaps deleted repos' git dirs, going by which checkouts lead into each
    // (git-dir-reaper.ts). An emptied checkout whose pointer survives waits a grace cycle: a big clone can be briefly
    // empty.
    const gitDirs = createGitDirReaper({ workspaceRoot: workspace.root, historyRoot, logger, git, graceMs: SNAPSHOT_INTERVAL_MS * 1.5 });
    // The repos after this cycle's heal: discovered again only when it wrote or removed a pointer.
    const healedRepos = async (): Promise<string[]> => {
        const found = await discoverRepos(workspace.root);
        return (await gitDirs.heal(found)) ? discoverRepos(workspace.root) : found;
    };

    const heads = createScopeHeads(git, bare);

    // One snapshot commit for a scope; undefined when its tree is unchanged.
    const snapshotScope = async (scope: Scope, id: string, trigger: SnapshotTrigger, label: string | undefined): Promise<string | undefined> => {
        await ensureScope(scope);
        await healGitPointer(scope);
        const run = { cwd: scope.worktree, env: scopeEnv(scope) };
        if ((await leaveOutOfSnapshot(git, scope, run, logger)) === "nothing" && (await heads.standing(scope))) {
            return undefined;
        }
        try {
            await git([...largeFilesConfig(scope.gitDir), "-c", "advice.addEmbeddedRepo=false", "add", "-A", "--ignore-errors"], run);
        } catch (error) {
            // A commit-less embedded repo aborts `add -A`; keep whatever got staged rather than losing the run.
            logger.warn({ err: error, scope: scope.name }, "history: partial add, snapshotting what staged");
        }
        const tree = (await git(["write-tree"], run)).stdout.trim();
        const prev = await heads.head(scope);
        if (prev !== undefined && (await heads.treeOf(scope, prev)) === tree) {
            await heads.record(scope, prev, tree);
            return undefined;
        }
        const commit = (
            await git(
                [
                    "-c",
                    `user.name=${AGENT_GIT_AUTHOR.name}`,
                    "-c",
                    `user.email=${AGENT_GIT_AUTHOR.email}`,
                    "commit-tree",
                    tree,
                    ...(prev !== undefined ? ["-p", prev] : []),
                    "-m",
                    `snapshot ${id} ${trigger}`,
                    // The label rides in the commit body, the subject keeps its fixed 3-word grammar.
                    ...(label !== undefined ? ["-m", label] : []),
                ],
                run,
            )
        ).stdout.trim();
        await git(["update-ref", "refs/snapshots/head", commit], run);
        await heads.record(scope, commit, tree);
        // Plumbing never auto-gcs; without this, loose objects pile up forever.
        await git(["gc", "--auto", "-q"], bare(scope));
        return commit;
    };

    // Every scope that ever recorded history, deleted repos stay listable, diffable, and restorable.
    const knownScopes = async (): Promise<Scope[]> => {
        const entries = await readdir(scopesRoot).catch(() => []);
        return entries.filter((name) => name.endsWith(".git")).map((name) => scopeOf(decodeURIComponent(name.slice(0, -".git".length))));
    };

    const scopeLog = async (scope: Scope): Promise<ScopeCommit[]> => {
        const bases = await retentionBases(scope.gitDir);
        let stdout: string;
        try {
            // -z separates records with NUL; the label (%b) can contain newlines that would break a plain split.
            stdout = (await git(["log", "-z", "-n", "500", "--format=%H%x1f%ct%x1f%s%x1f%b", "refs/snapshots/head"], bare(scope))).stdout;
        } catch {
            return [];
        }
        const commits: ScopeCommit[] = [];
        for (const record of stdout.split("\0")) {
            const [sha, seconds, subject, body] = record.split("\x1f");
            const [word, id, trigger] = (subject ?? "").split(" ");
            const parsed = SnapshotTriggerSchema.safeParse(trigger);
            if (sha === undefined || sha === "" || seconds === undefined || word !== "snapshot" || id === undefined || !parsed.success) {
                continue;
            }
            // A retention base carries the state from before the cut for the points after it, and is no checkpoint itself.
            if (bases.has(sha)) {
                commits.push({ sha, at: Number(seconds) * 1000, id, trigger: "interval" });
                continue;
            }
            const label = body?.trim();
            commits.push({
                sha,
                at: Number(seconds) * 1000,
                id,
                trigger: parsed.data,
                ...(label !== undefined && label !== "" ? { label } : {}),
            });
        }
        return commits;
    };

    interface SnapshotGroup extends Snapshot {
        // scope name → that scope's commit in this snapshot.
        readonly commits: Map<string, string>;
    }

    interface HistoryIndex {
        // Every snapshot group, newest first, hidden interval captures included (restore/stateAt need them).
        readonly groups: SnapshotGroup[];
    }

    // Caches historyIndex() while `indexRead` is fresh: `indexRead.changed()` (a change, a restore, a cut) or INDEX_MAX_MS ends it.
    let indexCache: HistoryIndex | undefined;
    const indexRead = freshness({ maxAgeMs: INDEX_MAX_MS });

    const historyIndex = async (): Promise<HistoryIndex> => {
        if (indexCache !== undefined && indexRead.fresh()) {
            return indexCache;
        }
        // Taken as the logs are read, so a snapshot landing mid-read leaves the result stale rather than trusted.
        indexRead.taken();
        // Per scope, each snapshot id's place in that scope's log, newest first: 0 is its head.
        const positions: Map<string, number>[] = [];
        const byId = new Map<string, { id: string; at: number; trigger: SnapshotTrigger; label?: string; commits: Map<string, string> }>();
        for (const scope of await knownScopes()) {
            const log = await scopeLog(scope);
            positions.push(new Map(log.map((commit, index) => [commit.id, index])));
            for (const commit of log) {
                const group = byId.get(commit.id) ?? {
                    id: commit.id,
                    at: commit.at,
                    trigger: commit.trigger,
                    ...(commit.label !== undefined ? { label: commit.label } : {}),
                    commits: new Map<string, string>(),
                };
                group.at = Math.max(group.at, commit.at);
                group.commits.set(scope.name, commit.sha);
                byId.set(commit.id, group);
            }
        }
        // Newest first, in the order the snapshots were taken. A scope's own log is its parent chain, which orders two
        // snapshots for real wherever one log holds both; their commit times only order two that no log holds together,
        // since they are whole seconds and come from a clock that can be stepped back: ordered by time first, a checkpoint
        // taken after such a step read as older than the one before it, and diffed against the empty tree.
        const newestFirst = (a: SnapshotGroup, b: SnapshotGroup): number => {
            for (const log of positions) {
                const left = log.get(a.id);
                const right = log.get(b.id);
                if (left !== undefined && right !== undefined && left !== right) {
                    return left - right;
                }
            }
            return b.at - a.at;
        };
        indexCache = { groups: [...byId.values()].toSorted(newestFirst) };
        return indexCache;
    };

    // The checkpoint timeline, what list/diff/restore expose; interval captures never surface here.
    const visibleGroups = async (): Promise<SnapshotGroup[]> => (await historyIndex()).groups.filter((group) => VISIBLE_TRIGGERS.has(group.trigger));

    const findGroup = async (id: string): Promise<SnapshotGroup | undefined> => (await visibleGroups()).find((group) => group.id === id);

    // The checkpoint a visible group is diffed against, undefined for the oldest (⇒ the empty tree).
    const previousVisible = async (group: SnapshotGroup): Promise<SnapshotGroup | undefined> => {
        const visible = await visibleGroups();
        const position = visible.findIndex((candidate) => candidate.id === group.id);
        return visible[position + 1];
    };

    // A scope's commit at-or-before a group's place on the timeline: its own commit there, else the one of the nearest
    // older group that has one (by the timeline's order, not the clock's). undefined means the scope didn't exist yet.
    const stateAt = async (scope: Scope, group: SnapshotGroup): Promise<string | undefined> => {
        const own = group.commits.get(scope.name);
        if (own !== undefined) {
            return own;
        }
        const { groups } = await historyIndex();
        const position = groups.findIndex((candidate) => candidate.id === group.id);
        return position === -1 ? undefined : groups.slice(position + 1).find((older) => older.commits.has(scope.name))?.commits.get(scope.name);
    };

    const STATUS_BY_LETTER: Record<string, SnapshotChange["status"]> = { A: "added", M: "modified", D: "deleted", T: "type-changed" };

    const scopeDiff = async (scope: Scope, from: string, to: string): Promise<SnapshotChange[]> => {
        const { stdout } = await git(["diff-tree", "-r", "--name-status", "-z", from, to], bare(scope));
        const parts = stdout.split("\0");
        const changes: SnapshotChange[] = [];
        for (let index = 0; index + 1 < parts.length; index += 2) {
            const status = STATUS_BY_LETTER[parts[index] ?? ""];
            const path = parts[index + 1];
            if (status !== undefined && path !== undefined && path !== "") {
                changes.push({ scope: scope.name, path, status });
            }
        }
        return changes;
    };

    // A file's content at <commit>:<path>; undefined if absent, size-only if over the ship cap, flagged if binary.
    const fileAt = async (scope: Scope, sha: string, path: string): Promise<CheckpointSide | undefined> => {
        const spec = `${sha}:${path}`;
        let bytes: number;
        try {
            bytes = Number((await git(["cat-file", "-s", spec], bare(scope))).stdout.trim());
        } catch {
            return undefined;
        }
        if (bytes > MAX_FILE_DIFF_BYTES) {
            return { bytes };
        }
        const content = (await git(["cat-file", "-p", spec], bare(scope))).stdout;
        return content.includes("\0") ? { binary: true, bytes } : { content, bytes };
    };

    // Serialize snapshot + restore, they share the per-scope snapshot.index files.
    const serialize = serialLock();

    // Each scope's change count when its last interval sweep ran: a sweep over a checkout nothing touched since is skipped.
    const sweptAt = new Map<string, { readonly generation: number; readonly at: number }>();
    const untouched = async (scope: Scope, generation: number | undefined): Promise<boolean> => {
        const swept = sweptAt.get(scope.name);
        return (
            swept !== undefined &&
            swept.generation === generation &&
            (Date.now() - swept.at < HIDDEN_WRITES_MAX_MS || !(await hidesFromTheFeed(scope)))
        );
    };

    const snapshotAll = async (trigger: SnapshotTrigger, label?: string): Promise<string | undefined> => {
        await mkdir(scopesRoot, { recursive: true });
        // Heal, discover, sync excludes, then snapshot, so excludes are never staler than this cycle's repo set.
        const repoIds = await healedRepos();
        const rootScope = scopeOf("root");
        await ensureScope(rootScope);
        await syncRootExcludes(historyRoot, repoIds);
        const id = randomUUID();
        const cleanLabel = label !== undefined ? sanitizeLabel(label) : undefined;
        let changed = false;
        for (const scope of [rootScope, ...repoIds.map(scopeOf)]) {
            try {
                // Read before the snapshot, so a change landing during it moves the count past what is recorded.
                const generation = await checkoutGeneration(scope.worktree);
                if (trigger === "interval" && (await untouched(scope, generation))) {
                    continue;
                }
                if ((await snapshotScope(scope, id, trigger, cleanLabel)) !== undefined) {
                    changed = true;
                }
                if (generation !== undefined) {
                    sweptAt.set(scope.name, { generation, at: Date.now() });
                }
            } catch (error) {
                logger.warn({ err: error, scope: scope.name }, "history: scope snapshot failed");
            }
        }
        if (changed) {
            indexRead.changed();
        }
        return changed ? id : undefined;
    };

    // Matches the worktree to the scope's tree at `sha`: clean removes files added since (ignored paths survive, the
    // large files no snapshot records among them), checkout-index -u writes it back and refreshes stat info.
    const restoreScope = async (scope: Scope, sha: string): Promise<void> => {
        await mkdir(scope.worktree, { recursive: true });
        await healGitPointer(scope);
        const run = { cwd: scope.worktree, env: scopeEnv(scope) };
        await git(["read-tree", sha], run);
        await git([...largeFilesConfig(scope.gitDir), "clean", "-q", "-f", "-d"], run);
        await git(["checkout-index", "-q", "-f", "-a", "-u"], run);
    };

    const restoreAll = async (group: SnapshotGroup): Promise<void> => {
        await snapshotAll("pre-restore");
        const scopes = await knownScopes();
        // Restored repos must be excluded before the root scope's clean runs, or it wipes the just-restored worktrees.
        await syncRootExcludes(
            historyRoot,
            scopes.filter((scope) => scope.name !== "root").map((scope) => scope.name),
        );
        // Restores every known scope, not only those the snapshot lists as changed; one created later is left in place.
        for (const scope of scopes) {
            const sha = await stateAt(scope, group);
            if (sha === undefined) {
                continue;
            }
            try {
                await restoreScope(scope, sha);
            } catch (error) {
                logger.warn({ err: error, scope: scope.name }, "history: scope restore failed");
            }
        }
        // Record the restore point; history is append-only, never rewound.
        await snapshotAll("restore");
        indexRead.changed();
    };

    let stopSweeps: (() => void) | undefined;
    // Unref'd: a pending user snapshot never holds the daemon open.
    const userWrites = new Delayer<void>(USER_WRITE_DEBOUNCE_MS, { unref: true });
    const snapshot = (trigger: SnapshotTrigger, label?: string): Promise<string | undefined> => serialize(() => snapshotAll(trigger, label));

    return {
        start: (changes) => {
            stopSweeps ??= changeSweeps(
                changes,
                async () => void (await snapshot("interval")),
                (error) => logger.warn({ err: error }, "history: interval snapshot failed"),
            );
        },
        stop: () => {
            stopSweeps?.();
            stopSweeps = undefined;
            userWrites.cancel();
        },
        snapshot,
        notifyUserWrite: () => {
            void userWrites.trigger(() => {
                void snapshot("user").catch((error: unknown) => logger.warn({ err: error }, "history: user snapshot failed"));
            });
        },
        list: async () =>
            (await visibleGroups()).map(({ id, at, trigger, label }) => (label !== undefined ? { id, at, trigger, label } : { id, at, trigger })),
        // A checkpoint's diff spans everything since the previous visible checkpoint; captures hidden in between are
        // folded in by design.
        diff: async (id) => {
            const group = await findGroup(id);
            if (group === undefined) {
                return undefined;
            }
            const base = await previousVisible(group);
            const changes: SnapshotChange[] = [];
            for (const scope of await knownScopes()) {
                const to = await stateAt(scope, group);
                if (to === undefined) {
                    continue;
                }
                const from = base !== undefined ? await stateAt(scope, base) : undefined;
                if (from === to) {
                    continue;
                }
                changes.push(...(await scopeDiff(scope, from ?? EMPTY_TREE, to)));
            }
            return changes;
        },
        fileDiff: async (id, scopeName, path) => {
            const group = await findGroup(id);
            if (group === undefined) {
                return undefined;
            }
            const scope = scopeOf(scopeName);
            const to = await stateAt(scope, group);
            if (to === undefined) {
                return undefined;
            }
            const base = await previousVisible(group);
            const from = base !== undefined ? await stateAt(scope, base) : undefined;
            const before = from !== undefined ? await fileAt(scope, from, path) : undefined;
            const after = await fileAt(scope, to, path);
            const flagged = before?.binary === true || after?.binary === true;
            // Over the cap: patches the same commit pair against the previous visible checkpoint, not the raw parent.
            if (overCap(before) || overCap(after)) {
                const { binary, partial } = await partialDiff(
                    async (args) => (await git(args, bare(scope))).stdout,
                    [from ?? EMPTY_TREE, to, "--", path],
                    { before: before?.bytes, after: after?.bytes },
                );
                return { ...(binary || flagged ? { binary: true } : {}), partial };
            }
            return {
                ...(before?.content !== undefined ? { before: before.content } : {}),
                ...(after?.content !== undefined ? { after: after.content } : {}),
                ...(flagged ? { binary: true } : {}),
            };
        },
        // Same two commits fileDiff pairs, as rev-specs instead of read text, so the raw route serves exactly the side
        // the checkpoint's diff showed.
        fileBlob: async (id, scopeName, path, side) => {
            const group = await findGroup(id);
            if (group === undefined) {
                return undefined;
            }
            const scope = scopeOf(scopeName);
            if (side === "after") {
                const to = await stateAt(scope, group);
                return to === undefined ? undefined : { dir: scope.gitDir, spec: `${to}:${path}` };
            }
            const base = await previousVisible(group);
            const from = base !== undefined ? await stateAt(scope, base) : undefined;
            return from === undefined ? undefined : { dir: scope.gitDir, spec: `${from}:${path}` };
        },
        restore: async (id) => {
            const group = await findGroup(id);
            if (group === undefined) {
                return false;
            }
            await serialize(() => restoreAll(group));
            return true;
        },
        prune: async (before) => {
            // The cut under the lock (a failed one can still have moved the boundary, so the list is read again); the gc
            // after it, outside: pruned with a grace, it never takes what a snapshot beside it is writing.
            const cut = await serialize(async () => {
                const outcome = await cutScopes({ git, logger, scopes: await knownScopes(), bareOf: bare }, before);
                indexRead.changed();
                return outcome;
            });
            await collectScopes({ git, logger, bareOf: bare, graceMs: options.retentionGraceMs, now: options.now }, cut.collect);
            return cut.removed;
        },
    };
};
