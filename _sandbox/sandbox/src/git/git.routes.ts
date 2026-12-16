import { derivingRepos } from "../conversations/land/rederive.js";
import { mapBounded } from "./review/scan-repos.js";
import { gitRoutesInViews } from "./review/git-view.routes.js";
import { writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { scopedPaths } from "@intentic/sandbox-contract/schemas/git/git-scope";
import { type GitChange, type GitChanges, isScratch, type OriginAgent, type RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { ORPCError } from "@orpc/server";
import type { GitView } from "@intentic/sandbox-contract/schemas/git/git-view";
import { gitViewKey, gitViewRepoDir, gitViewRepos, gitViewHistory } from "./review/git-view.js";
import type { Services } from "../composition.js";
import { repoGitDir, syncRootExcludes, syncProjectExcludes } from "../workspace/layout/git-layout.js";
import { isValidRepoId } from "../workspace/layout/repo-discovery.js";
import { currentRepos } from "../workspace/watch/repo-watch.js";
import { isControlPlanePath, isReviewableStatePath, resolveWithin } from "../workspace/files/workspace-files-paths.js";
import type { ActionResult } from "./changes/changes-commits.js";
import { MAX_REPO_CHANGES } from "./changes/changes.js";
import { createChipStaging } from "./changes/chip-staging.js";
import { createCoalescedScan } from "./review/coalesced-scan.js";
import { conflictedSides, stagedSides, unstagedSides, withCodeCounts } from "./changes/code-counts.js";
import { createIndexTargets, ownWork } from "./changes/index-targets.js";
import { createDiscardRuns } from "./ops/discard-runs.js";
import { AGENT_GIT_AUTHOR } from "../git-identity.js";
import { callerSigner, withRequester } from "./attribution/commit-attribution.js";
import { gitFailureReason } from "./git.js";
import { createPushRuns } from "./ops/push-run.js";
import { everyPush, type PushesFor } from "./every-push.js";
import { backupRoutes } from "./remote/backup/backup.routes.js";
import { arrivalLanding } from "./remote/project-arrival.js";
import { gitImplementer, indexRoutes } from "./index.routes.js";
import type { QueuedCommits } from "./ops/queued-commits.js";
import { commitDoor, createGitQueuedCommits, queuedCommitRoutes } from "./queued-commits.routes.js";
import { createOffMainLine, mainLineRoutes } from "./main-line.routes.js";
import { opt } from "../opt.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { branchLandings } from "./review/branch-landings.js";
import { callerFence } from "../areas/area-scope.js";
import { refuseFenced } from "../workspace/layout/workspace-fence.js";

export { MAX_REPO_CHANGES };

// Splits MAX_REPO_CHANGES across staged/unstaged (conflicts always pass through); `truncated` per side is what fell off
// each (0/0 = shipped whole).
export const capRepoChanges = (
    conflicted: GitChange[],
    staged: GitChange[],
    unstaged: GitChange[],
): { conflicted: GitChange[]; staged: GitChange[]; unstaged: GitChange[]; truncated: { staged: number; unstaged: number } } => {
    const stagedBudget = Math.max(0, MAX_REPO_CHANGES - conflicted.length);
    const unstagedBudget = Math.max(0, stagedBudget - staged.length);
    return {
        conflicted,
        staged: staged.length > stagedBudget ? staged.slice(0, stagedBudget) : staged,
        unstaged: unstaged.length > unstagedBudget ? unstaged.slice(0, unstagedBudget) : unstaged,
        truncated: { staged: Math.max(0, staged.length - stagedBudget), unstaged: Math.max(0, unstaged.length - unstagedBudget) },
    };
};

// Fairness bound on concurrent repo scans, not a throughput cap; sized from the machine's own core count.
const SCAN_CONCURRENCY = Math.max(2, Math.min(8, availableParallelism()));

// Per-repo git ops over `root` (the /work repo) and every discovered repo; unknown repo is NOT_FOUND, an escaping path
// BAD_REQUEST, missing file NOT_FOUND.
export const routesInView = (services: Services, queued: QueuedCommits, view: GitView | undefined, pushes: PushesFor) => {
    const i = gitImplementer();
    const { checkpoint, notifyWrite } = gitViewHistory(services, view);
    // Rewrites the --separate-git-dir pointer if deleted, mirroring history's healGitPointer convention
    // (/history/gits/<name>).
    const healPointer = async (repo: string, dir: string): Promise<void> => {
        if (view !== undefined) { return; }
        if (await pathExists(join(dir, ".git"))) {
            return;
        }
        const gitDir = repoGitDir(services.config.historyRoot, repo);
        if (await pathExists(gitDir)) {
            await writeFile(join(dir, ".git"), `gitdir: ${gitDir}\n`);
        }
    };
    const repoDir = async (repo: string): Promise<string> => {
        if (view !== undefined) {
            return gitViewRepoDir(services, view, repo);
        }
        if (repo === "root") {
            await healPointer(repo, services.workspace.root);
            return services.workspace.root;
        }
        if (isValidRepoId(repo)) {
            const dir = join(services.workspace.root, repo);
            if (await pathExists(dir)) {
                await healPointer(repo, dir);
                return dir;
            }
        }
        throw new ORPCError("NOT_FOUND", { message: "unknown repo" });
    };
    // Bars a path from leaving the repo dir or reaching the control plane (for `root`, that dir is the workspace);
    // control-plane hits 404, matching the workspace routes.
    const guardRepoPath = (dir: string, path: string): string => {
        const target = resolveWithin(dir, path);
        if (target === undefined) {
            throw new ORPCError("BAD_REQUEST", { message: "invalid path" });
        }
        if (isControlPlanePath(dir, target)) {
            throw new ORPCError("NOT_FOUND", { message: "not found" });
        }
        return target;
    };
    // Same two floors as guardRepoPath, plus a carve-out for a tracked, `versioned` control-plane entry
    // (capabilities.json) so its diff isn't 404'd; the write path still refuses it.
    const guardDiffPath = (dir: string, path: string): string => {
        const target = resolveWithin(dir, path);
        if (target === undefined) {
            throw new ORPCError("BAD_REQUEST", { message: "invalid path" });
        }
        if (isControlPlanePath(dir, target) && !isReviewableStatePath(dir, target)) {
            throw new ORPCError("NOT_FOUND", { message: "not found" });
        }
        return target;
    };
    // Serializes user writes here with an agent's land (conversations/land.ts) on the same repo lock (worktrees.withRepoLock);
    // never nest calls, the chain is a queue, not reentrant. Read-only routes stay outside it.
    const onRepo = async <T>(repo: string, task: (dir: string) => Promise<T>): Promise<T> => {
        const dir = await repoDir(repo);
        return services.agentWorktrees.withRepoLock(repo, () => task(dir));
    };

    // What a target names in a repo, and the index moves over it (index-targets.ts).
    const targets = createIndexTargets(services);
    // An origin chip's staging, remembered per repo and origin so clearing the chip puts back exactly what lighting it
    // replaced (chip-staging.ts). Only the unstaged side: staging a conflict marks it resolved, which no chip does for
    // the owner. Callers hold the repo lock.
    const chips = createChipStaging({
        indexEntries: services.git.indexEntries,
        writeIndexEntries: services.git.writeIndexEntries,
        stagePaths: services.git.stagePaths,
    });
    const lightChip = async (repo: string, dir: string, origin: string): Promise<void> => {
        const { head, unstaged } = await services.git.changedFiles(dir);
        const origins = await services.agentOrigins.forRepo(repo, dir, head, view);
        const scratch = await targets.scratchIn(repo, dir);
        const paths = scopedPaths({ conflicted: [], staged: [], unstaged: ownWork(repo, unstaged) }, ["unstaged"], { origin }, origins);
        await chips.light(repo, dir, origin, head, paths.filter((path) => !isScratch(path, scratch)));
    };
    const clearChip = (repo: string, dir: string, origin: string): Promise<void> =>
        chips.clear(repo, dir, origin, async () => (await services.git.changedFiles(dir)).head);

    // Repos mid-commit or mid-discard; held here (not per-tab) so a reload or second tab agrees; empty again on restart.
    const committing = new Set<string>();
    const discards = createDiscardRuns();
    const runningNow = () => {
        const deriving = view === undefined ? derivingRepos(services.workspace.root) : [];
        const discarding = discards.repos();
        return {
            ...opt("deriving", deriving.length > 0 ? deriving : undefined),
            ...opt("committing", committing.size > 0 ? [...committing] : undefined),
            ...opt("discarding", discarding.length > 0 ? discarding : undefined),
        };
    };
    // A commit starting or ending moves `committing` on the Changes answer, which a refused or empty commit moves nothing
    // else for: every window's review reads it again on `landings`, where a window that did not press it asked every second.
    const whileCommitting = async <T>(repo: string, run: () => Promise<T>): Promise<T> => {
        committing.add(repo);
        publishRuntimeChange("landings");
        try {
            return await run();
        } finally {
            committing.delete(repo);
            publishRuntimeChange("landings");
        }
    };

    // Memoized scan (coalesced-scan.ts); every mutation drops it so a refetch isn't answered by a stale one.
    const scans = createCoalescedScan(services, view === undefined, () => scanAll(), () => scannedRepos);
    const invalidateScan = scans.invalidate;
    // The main tree's pushes are the daemon's own set, shared with the back-up rule (land/settle/push-landed.ts); a view keeps its own.
    const pushRuns = view === undefined ? services.pushRuns : createPushRuns(services, invalidateScan);
    if (view === undefined) {
        pushRuns.onSettled((run) => run.status === "passed" && invalidateScan());
    }
    // A sequence/HEAD-moving op: checkpoints the tree first (so even a rewrite stays reversible), runs it, and records
    // the result on a clean apply.
    const guarded = (repo: string, label: string, run: (dir: string) => Promise<ActionResult>): Promise<ActionResult> =>
        onRepo(repo, async (dir) => {
            await checkpoint(dir, label);
            const result = await run(dir);
            if (result.ok) {
                invalidateScan();
                notifyWrite();
            }
            return result;
        });
    const offMainLine = createOffMainLine();
    const mainBranchOf = (dir: string, branch?: string) => view === undefined ? offMainLine(dir, branch) : Promise.resolve(undefined);
    // Repo dirs the last scan walked; the real driver behind scan latency.
    let scannedRepos = 0;
    // One repo's review row, used both by the workspace scan and by the commit route re-reading the repo it just wrote
    // (inside its own lock, no rescan needed). `undefined` means the inclusion rule found nothing to show.
    const scanRepo = async (repo: string, dir: string): Promise<RepoChanges | undefined> =>
        // Tracked per repo: repos run concurrently, so overall scan duration alone can't say which one is slow.
        services.perf.track("git.scan.repo", { repo }, async (): Promise<RepoChanges | undefined> => {
            try {
                await healPointer(repo, dir);
                // Status runs first since it's the long pole and already yields branch/HEAD sha, saving a spawn for
                // remoteState and attribution; the halted-op check spawns nothing (stat only) and runs alongside it.
                const [{ branch, head, conflicted, staged, unstaged, blobs }, operation] = await Promise.all([
                    services.git.changedFiles(dir),
                    // Turns "these files are conflicted" into "a rebase stopped here".
                    services.git.operationInProgress(dir),
                ]);
                const worktree = ownWork(repo, unstaged);
                const [scratch, mainBranch] = await Promise.all([targets.scratchRow(repo, dir, worktree), mainBranchOf(dir, branch)]);
                // `remote` feeds the sync bar; `landed` is which agent touched each path, independently of it.
                const [remote, landed] = await Promise.all([
                    services.git.remoteState(dir, { branch }),
                    // Attribution only decorates rows; a failure here degrades to none, not a whole-repo error.
                    services.agentOrigins.forRepo(repo, dir, head, view).catch((error: unknown) => {
                        services.logger.debug({ err: error, repo }, "git changes: origins unavailable");
                        return {};
                    }),
                ]);
                // A clean repo still appears if there's remote work to do: ahead/behind upstream, or publishable
                // (remote but no upstream yet, and a commit to send: `remote.branch` is absent for an unborn one).
                const publishable = remote.branch !== undefined && remote.remote !== undefined && remote.upstream === undefined;
                if (
                    conflicted.length > 0 ||
                    staged.length > 0 ||
                    worktree.length > 0 ||
                    remote.ahead > 0 ||
                    remote.behind > 0 ||
                    publishable ||
                    // A halted, clean-tree repo is rare but real; it's the only place Abort lives, so it must still
                    // show.
                    operation !== undefined ||
                    // Off its main line, the way back must show even on a clean tree (main-line-lock.ts).
                    mainBranch !== undefined
                ) {
                    const capped = capRepoChanges(conflicted, staged, worktree);
                    // Code-only +/- per row (code-counts.ts), computed here so a badge never moves after it's drawn.
                    // Done after the cap (uncounted rows aren't shipped) and per side (a partial file has two diffs).
                    const [countedConflicted, countedStaged, countedUnstaged] = await Promise.all([
                        withCodeCounts(dir, capped.conflicted, conflictedSides(dir, head)),
                        withCodeCounts(dir, capped.staged, stagedSides(head, blobs)),
                        withCodeCounts(dir, capped.unstaged, unstagedSides(dir, blobs)),
                    ]);
                    // Limited to paths this scan actually reports (capped lists): an agent's landed delta outlives the
                    // review, so the full set would attribute files no longer changed.
                    const dirty = new Set(
                        [...capped.conflicted, ...capped.staged, ...capped.unstaged].flatMap((change) =>
                            change.from === undefined ? [change.path] : [change.path, change.from],
                        ),
                    );
                    // Copied out: the attribution map is shared with every scan until the head moves.
                    const origins = Object.fromEntries(
                        Object.entries(landed)
                            .filter(([path]) => dirty.has(path))
                            .map(([path, ids]) => [path, [...ids]]),
                    );
                    return {
                        repo,
                        ...(branch !== undefined ? { branch } : {}),
                        ...opt("mainBranch", mainBranch),
                        conflicted: countedConflicted,
                        ...(operation !== undefined ? { operation } : {}),
                        staged: countedStaged,
                        unstaged: countedUnstaged,
                        ...(capped.truncated.staged + capped.truncated.unstaged > 0 ? { truncated: capped.truncated } : {}),
                        ...scratch,
                        remote,
                        ...(Object.keys(origins).length > 0 ? { origins } : {}),
                    };
                }
                return undefined;
            } catch (error) {
                // A broken repo must not 500 the panel or vanish from it; the reason rides back in the response. Logged
                // at debug, since the client is already told and this can fire every poll.
                services.logger.debug({ err: error, repo }, "git changes: repo unscannable");
                return {
                    repo,
                    conflicted: [],
                    staged: [],
                    unstaged: [],
                    error: gitFailureReason(error, "git could not read this repo"),
                };
            }
        });

    // Resolves agent identities against the full registry, not just live agents (an archived one's landed lines still
    // sit in the tree). Shared with the commit route so both answer on the same terms.
    const identifyOrigins = (repos: readonly RepoChanges[]): Record<string, OriginAgent> =>
        services.agentOrigins.identify(new Set(repos.flatMap((scanned) => Object.values(scanned.origins ?? {}).flat())));

    const scanAll = async (): Promise<GitChanges> => {
        if (view !== undefined) {
            const scanned = await mapBounded(gitViewRepos(services, view), SCAN_CONCURRENCY, async (repo) => scanRepo(repo, await repoDir(repo)));
            const repos = scanned.filter((repo) => repo !== undefined);
            const originAgents = identifyOrigins(repos);
            return { repos, ...(Object.keys(originAgents).length > 0 ? { originAgents } : {}) };
        }
        const repoIds = await services.perf.track("git.discover", {}, () => currentRepos(services.workspace.root));
        // Converges root excludes on the repo set first, so a fresh clone isn't swept into the root scope.
        await syncRootExcludes(services.config.historyRoot, repoIds);
        // Project repos get the same heavy-dir excludes in info/exclude, so a fresh pip install doesn't show 50k changes.
        await syncProjectExcludes(services.workspace.root, repoIds);
        // A project folder mid-copy waits for the commit that files it as received (remote/project-arrival.ts): no phantom 99+.
        const candidates = [
            { repo: "root", dir: services.workspace.root },
            ...repoIds.filter((id) => !arrivalLanding(id)).map((id) => ({ repo: id, dir: join(services.workspace.root, id) })),
        ];
        scannedRepos = candidates.length;
        // Each candidate has its own .git, so scans run concurrently, up to SCAN_CONCURRENCY at once.
        const scanned = await mapBounded(candidates, SCAN_CONCURRENCY, (candidate) => scanRepo(candidate.repo, candidate.dir));
        const repos = scanned.filter((repo) => repo !== undefined);
        const originAgents = identifyOrigins(repos);
        return { repos, ...(Object.keys(originAgents).length > 0 ? { originAgents } : {}) };
    };

    const changesNow = async (): Promise<GitChanges> => ({ ...(await scans.read()), ...runningNow() });

    const indexDeps = { services, repoDir, onRepo, whileCommitting, invalidateScan, targets, lightChip, scanRepo, identifyOrigins };

    const routes = {
        branchLandings: i.branchLandings.handler(async ({ input, context }) => {
            refuseFenced(callerFence(await services.areas.list(), context.identity), input.repo === "root" ? "" : input.repo);
            const main = await repoDir(input.repo);
            const dir = await services.branchCheckouts.refresh(input.repo, input.branch);
            return branchLandings(dir, main, input.before);
        }),
        // Review set plus what is running, read after the scan settles (not merged into the memoized result), so a commit or
        // discard that starts or ends during the coalesce window still shows.
        changes: i.changes.handler(changesNow),
        viewChanges: i.viewChanges.handler(changesNow),
        // `side` is the clicked row's own comparison, not a convenience: for a partially staged file, HEAD↔worktree
        // matches neither list. Agent reviews use their own ref-vs-worktree route (no index to split).
        fileDiff: i.fileDiff.handler(async ({ input }) => {
            const dir = await repoDir(input.repo);
            guardDiffPath(dir, input.path);
            if (input.side === "staged") {
                return services.git.stagedFileDiff(dir, input.path);
            }
            // An unmerged path diffs against HEAD, not the index: it has no stage 0.
            return input.side === "conflicted" ? services.git.conflictedFileDiff(dir, input.path) : services.git.unstagedFileDiff(dir, input.path);
        }),
        // Repo set for the tree affordance and the graph's switcher; `root` is implicit, so this holds only the nested
        // repos (same set as the Changes panel and history scopes).
        repos: i.repos.handler(async () => ({ repos: await currentRepos(services.workspace.root) })),
        // The workspace itself can be published too. A repo whose remote can't be read is skipped.
        remoteRepos: i.remoteRepos.handler(async () => {
            const ids = [`root`, ...(await currentRepos(services.workspace.root))];
            const entries = await Promise.all(
                ids.map(async (repo) => {
                    const dir = repo === `root` ? services.workspace.root : join(services.workspace.root, repo);
                    const found = await services.git.remoteProjectOf(dir).catch(() => undefined);
                    return found === undefined ? undefined : { repo, host: found.host, project: found.project };
                }),
            );
            return { repos: entries.filter((entry): entry is { repo: string; host: string; project: string } => entry !== undefined) };
        }),
        log: i.log.handler(async ({ input }) => {
            // Default page size when none is given: a small repo arrives whole, a large one isn't fully paid for.
            const { branch, commits, hasMore } = await services.git.commitLog(await repoDir(input.repo), input.limit ?? 300, input.skip ?? 0);
            return { repo: input.repo, ...(branch !== undefined ? { branch } : {}), commits: commits.map((commit) => withRequester(services, commit)), hasMore };
        }),
        commitDiff: i.commitDiff.handler(async ({ input }) => ({ files: await services.git.commitChanges(await repoDir(input.repo), input.sha) })),
        commitFileDiff: i.commitFileDiff.handler(async ({ input }) => {
            const dir = await repoDir(input.repo);
            guardDiffPath(dir, input.path);
            return services.git.commitFileDiff(dir, input.sha, input.path);
        }),
        // Commit-context-menu write actions. Branch/tag are non-destructive (a duplicate name's error just propagates);
        // checkout/reset/sequence ops auto-checkpoint via `guarded` or an inline snapshot.
        // What the worktree is halted in, if anything; a plain read kept outside `onRepo`'s lock, so explaining a stuck
        // repo never queues behind what's stuck it.
        operation: i.operation.handler(async ({ input }) => {
            const operation = await services.git.operationInProgress(await repoDir(input.repo));
            return { repo: input.repo, ...(operation !== undefined ? { operation } : {}) };
        }),
        // Checkpoints first since an abort throws away real conflict-resolution work; returns `ok: false` (not a throw)
        // when nothing is in progress, since a second Abort is ordinary.
        abort: i.abort.handler(({ input }) =>
            onRepo(input.repo, async (dir) => {
                const operation = await services.git.operationInProgress(dir);
                if (operation === undefined) {
                    return { ok: false, reason: "nothing in progress" };
                }
                await checkpoint(dir, `before aborting ${operation} in ${input.repo}`);
                await services.git.abortOperation(dir, operation);
                invalidateScan();
                notifyWrite();
                return { ok: true };
            }),
        ),
        // Read-only and outside the lock, like `operation`: a toolbar uses this to decide whether to offer Undo.
        undoable: i.undoable.handler(async ({ input }) => {
            const action = await services.git.undoableAction(await repoDir(input.repo));
            return { repo: input.repo, ...(action !== undefined ? { action } : {}) };
        }),
        // Checkpoints first: a hard undo discards the worktree, a soft one still moves the branch. Refusals (nothing to
        // undo, repo moved) come back as `ok: false`, not a throw.
        undo: i.undo.handler(({ input }) =>
            onRepo(input.repo, async (dir) => {
                await checkpoint(dir, `before undo in ${input.repo}`);
                const result = await services.git.undoLastAction(dir, input.previousSha, input.discardChanges === true);
                if (!result.ok) {
                    return { ok: false, reason: result.reason };
                }
                invalidateScan();
                notifyWrite();
                return { ok: true };
            }),
        ),
        // The stash list, and one entry's files diffed against the commit it was taken on.
        stashes: i.stashes.handler(async ({ input }) => ({ repo: input.repo, stashes: await services.git.stashList(await repoDir(input.repo)) })),
        stashDiff: i.stashDiff.handler(async ({ input }) => ({ files: await services.git.stashChanges(await repoDir(input.repo), input.ref) })),
        // Moves the worktree, so it takes the repo lock and records on the timeline; "nothing to stash" is a value, not
        // a throw.
        stashPush: i.stashPush.handler(({ input }) =>
            onRepo(input.repo, async (dir) => {
                const result = await services.git.stashPush(dir, {
                    ...opt("message", input.message),
                    ...opt("includeUntracked", input.includeUntracked),
                });
                if (result.ok) {
                    invalidateScan();
                    notifyWrite();
                }
                return result;
            }),
        ),
        // A conflict leaves markers (pop keeps the entry too); nothing lost, so this is `ok: false`, not an error.
        stashApply: i.stashApply.handler(({ input }) =>
            guarded(input.repo, `before stash ${input.pop === true ? "pop" : "apply"} in ${input.repo}`, (dir) =>
                services.git.stashApply(dir, input.ref, input.pop === true),
            ),
        ),
        // The only unrecoverable stash verb: dropping leaves no ref pointing at the entry's commit, so this checkpoints
        // first to stay reversible from Checkpoints.
        stashDrop: i.stashDrop.handler(({ input }) =>
            onRepo(input.repo, async (dir) => {
                await checkpoint(dir, `before dropping ${input.ref} in ${input.repo}`);
                await services.git.stashDrop(dir, input.ref);
                invalidateScan();
                return { ok: true } as const;
            }),
        ),
        // A ref op, so no checkpoint; the remote half is opt-in per call and best-effort, and only the local half is
        // what the caller is told about.
        deleteTag: i.deleteTag.handler(({ input }) =>
            onRepo(input.repo, async (dir) => {
                await services.git.deleteTag(dir, input.name, input.remote);
                return { ok: true } as const;
            }),
        ),
        // A GitActionResult, not Ok: a rejected push is a reported outcome, not a 500.
        pushTag: i.pushTag.handler(({ input }) => onRepo(input.repo, (dir) => services.git.pushTag(dir, input.name, input.remote))),
        createBranch: i.createBranch.handler(async ({ input }) => {
            await services.git.createBranchAt(await repoDir(input.repo), input.name, input.sha);
            return { ok: true } as const;
        }),
        createTag: i.createTag.handler(async ({ input }) => {
            await services.git.createTagAt(await repoDir(input.repo), input.name, input.sha);
            return { ok: true } as const;
        }),
        reset: i.reset.handler(({ input }) =>
            onRepo(input.repo, async (dir) => {
                await checkpoint(dir, `before reset --${input.mode}`);
                await services.git.resetTo(dir, input.sha, input.mode);
                invalidateScan();
                notifyWrite();
                return { ok: true } as const;
            }),
        ),
        cherryPick: i.cherryPick.handler(({ input }) =>
            guarded(input.repo, `before cherry-pick ${input.sha.slice(0, 8)}`, (dir) => services.git.cherryPick(dir, input.sha, AGENT_GIT_AUTHOR)),
        ),
        // A revert and a merge make a commit of their own, signed for the person who pressed it (commit-attribution.ts);
        // a cherry-pick, a drop and a rebase keep each commit's own author.
        revert: i.revert.handler(({ input, context }) =>
            guarded(input.repo, `before revert ${input.sha.slice(0, 8)}`, async (dir) => services.git.revertCommit(dir, input.sha, await callerSigner(services, context.identity))),
        ),
        drop: i.drop.handler(({ input }) =>
            guarded(input.repo, `before drop ${input.sha.slice(0, 8)}`, (dir) => services.git.dropCommit(dir, input.sha, AGENT_GIT_AUTHOR)),
        ),
        merge: i.merge.handler(({ input, context }) =>
            guarded(input.repo, `before merge ${input.sha.slice(0, 8)}`, async (dir) => services.git.mergeCommit(dir, input.sha, await callerSigner(services, context.identity))),
        ),
        rebase: i.rebase.handler(({ input }) =>
            guarded(input.repo, `before rebase ${input.sha.slice(0, 8)}`, (dir) => services.git.rebaseOnto(dir, input.sha, AGENT_GIT_AUTHOR)),
        ),
        status: i.status.handler(async ({ input }) => services.git.status(await repoDir(input.repo))),
        // Stage and commit, the plain routes and the runs (index.routes.ts).
        ...indexRoutes(i, indexDeps),
        // A commit pressed before its message exists, made once it is (queued-commits.routes.ts).
        ...queuedCommitRoutes(i, { services, queued, view, repoDir }),
        // Checkout, branch-and-switch and the way back: the shared checkout stays on its main line (main-line.routes.ts).
        ...mainLineRoutes(i, { services, repoDir, onRepo, invalidateScan, checkpoint, notifyWrite, fixedCheckout: view !== undefined }),
        unstage: i.unstage.handler(({ input }) =>
            onRepo(input.repo, async (dir) => {
                await (input.chip === undefined ? targets.unstageTarget(input.repo, dir, input) : clearChip(input.repo, dir, input.chip));
                invalidateScan();
                return { ok: true } as const;
            }),
        ),
        branches: i.branches.handler(async ({ input }) => {
            const dir = await repoDir(input.repo);
            // Two independent read-only sweeps, fetched together since the switcher renders them as a pair.
            const [branches, remotes] = await Promise.all([services.git.listBranches(dir), services.git.listRemoteBranches(dir)]);
            return { branches, remotes };
        }),
        // Each returns a GitActionResult, so "no remote"/"no upstream"/"conflicts with upstream" render as reasons, not
        // 500s; only pull touches the worktree, so only pull checkpoints.
        remote: i.remote.handler(async ({ input }) => services.git.remoteState(await repoDir(input.repo))),
        fetch: i.fetch.handler(async ({ input }) => {
            const result = await services.git.fetchRemote(await repoDir(input.repo));
            if (result.ok) {
                // Fetch moves no file, but does move ahead/behind, which the Changes response carries.
                invalidateScan();
            }
            return result;
        }),
        pull: i.pull.handler(({ input }) =>
            onRepo(input.repo, async (dir) => {
                await checkpoint(dir, "before pull");
                const result = await services.git.pullRemote(dir, AGENT_GIT_AUTHOR);
                if (result.ok) {
                    invalidateScan();
                    notifyWrite();
                }
                return result;
            }),
        ),
        // A second press on the same target joins the first (discard-runs.ts). The restore point is taken twice: first
        // outside the repo lock, where waiting on a snapshot already hashing holds up no land or turn (189 s once), then
        // under it, quick by then, so nothing written in between goes unrecorded.
        discard: i.discard.handler(async ({ input, context }) => {
            await discards.run(input.repo, JSON.stringify([input.paths, input.scope]), async () => {
                await checkpoint(await repoDir(input.repo), `before discard in ${input.repo}`);
                await onRepo(input.repo, async (dir) => {
                    // Snapshot before discard: git can't walk this back (untracked deleted, no reflog for worktree state).
                    await checkpoint(dir, `before discard in ${input.repo}`);
                    // Named before the tree moves, so landed work going with it is read as this person's doing, not an agent's.
                    services.agents.noteRemover({ kind: "person", ...opt("email", context.identity?.email), ...opt("name", context.identity?.name) });
                    await targets.discardTarget(input.repo, dir, input);
                    invalidateScan();
                    // Worktree changed, so record it like any other user write.
                    notifyWrite();
                });
            });
            return { ok: true } as const;
        }),
        // The Push button and Back up (remote/backup/backup.routes.ts); the push polled below.
        ...backupRoutes(i, { services, repoDir, pushRuns, inView: view !== undefined }),
        pushState: i.pushState.handler(({ input }) => pushRuns.state(input.repo)),
        pushes: i.pushes.handler(({ context }) => pushes(context.identity)),
        // Cancelling a settled push is harmless: the kill just finds no pid to act on.
        pushCancel: i.pushCancel.handler(({ input }) => {
            pushRuns.cancel(input.repo);
            return { ok: true as const };
        }),
        files: i.files.handler(async ({ input }) => ({ files: await services.git.listFiles(await repoDir(input.repo)) })),
        readFile: i.readFile.handler(async ({ input }) => {
            const content = await services.files.read(guardRepoPath(await repoDir(input.repo), input.path));
            if (content === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "not found" });
            }
            return { path: input.path, content };
        }),
        writeFile: i.writeFile.handler(async ({ input }) => {
            await services.files.write(guardRepoPath(await repoDir(input.repo), input.path), input.content);
            invalidateScan();
            notifyWrite();
            return { ok: true } as const;
        }),
        // Write + single-path commit + push, under the repo lock and committing flag like the commit route (a land
        // mid-commit is the same race). Path is guarded before the lock, so a bad path never takes a queue slot.
        publishFile: i.publishFile.handler(async ({ input }) => {
            const dir = await repoDir(input.repo);
            const target = guardRepoPath(dir, input.path);
            const result = await whileCommitting(input.repo, () =>
                onRepo(input.repo, () =>
                    services.git.publishFile(dir, { path: input.path, content: input.content, message: input.message }, (content) =>
                        services.files.write(target, content),
                    ),
                ),
            );
            if (result.wrote) {
                invalidateScan();
                notifyWrite();
            }
            return result;
        }),
    };
    // How a commit queued on its message commits in this copy (queued-commits.routes.ts).
    return { routes, door: commitDoor(indexDeps), pushes: { view, pushRuns } };
};

// The git routes in every copy, each built on its first request and kept, and the daemon's one queue of commits waiting
// on their message, which commits in a copy through that copy's own routes.
export const createGitRoutes = (services: Services) => {
    const built = new Map<string, ReturnType<typeof routesInView>>();
    const pushes = everyPush(services, () => [...built.values()].map((copy) => copy.pushes));
    const inView = (view: GitView | undefined): ReturnType<typeof routesInView> => {
        const key = gitViewKey(view);
        const found = built.get(key) ?? routesInView(services, queued, view, pushes);
        built.set(key, found);
        return found;
    };
    const queued = createGitQueuedCommits(services, (view) => inView(view).door);
    return gitRoutesInViews(services, (view) => inView(view).routes);
};
