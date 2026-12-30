import { sandboxRef, sandboxScopeGuard } from "@intentic/extension-api";
import type { NoticeModel } from "@intentic/ui/async";
import type {
    PushRun,
    CommitResult,
    GitChanges,
    GitDiffSide,
    GitTarget,
    OriginAgent,
    RepoChanges,
    RepoTarget,
} from "@intentic/sandbox-contract/schemas/git/git";
import { computed, toValue, type MaybeRefOrGetter } from "vue";
import { isShared, scopeKey, SHARED_SCOPE, type ViewScope } from "../../app/workspaceScope";
import { withinScope } from "../../app/projectScope";
import { queryClient, UNPERSISTED } from "../../lib/queryPersistence";
import { floorUnlessPushed } from "../../client/sandbox/daemon/runtimePushes";
import { diffQuery, type DiffSource } from "./ahead/diffReads";
import { rereadCheckoutAsItsAgentWorks } from "./checkoutReread";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { PushRefused, refusalSummary } from "../workspace/push/refusalSummary";
import { sendPush } from "../workspace/push/pushOperation";
import { outgoingWork } from "../workspace/push/outgoingWork";
import { landingAgents, landingLineOf, landingNow, type LandingAgent } from "./landing";
import { landsEnded } from "./landEnded";
import { spliceRepoChanges } from "../workspace/changes/spliceRepoChanges";
import { recordableTotal } from "../workspace/changes/scratchFolders";
import { dropEditBuffers } from "../workspace/files/useEditBuffers";
import { usePushRun } from "../workspace/push/usePushRun";
import { runIndexJob } from "./indexRuns";
import { commitFix, pushFix, syncFix } from "./gitFixes";
import type { AgentFix } from "../fixes/agentFix";
import { agentReviewPrefixes, GIT_LOG, rpcKey, rpcPrefix, workingReviewKeys } from "../../lib/queryKeys";
import { t } from "@intentic/ui/i18n";
import { dismissOperation, operationAt, startOperation } from "../../workbench/operations/operations";
import { rereadAsTurnsEnd } from "./turnEndRefresh";
import { actionBusyIn, actionFailuresIn, COMMIT_SCOPE, dismissFailure, fileFailure, indexMoved, runBatch, runIndexMove } from "./actionRuns";
import { chipCleared, chipLit, commitEndedIn, commitsEndedIn, type IndexMove, movesIn, readingReview, settledBy, showMoves, withMoves } from "./indexMoves";
import { noteCommitted } from "./justCommitted";
import { recordSessionCommit } from "./sessionCommits";

rereadAsTurnsEnd();

// A file can have both staged and unstaged changes. A partial selection is staged before committing the whole index.
// The reviewed line is the commit boundary. Badge, panel and workspace share this module's state.

// Every mutation here reports through runBatch (actionRuns.ts): one busy span, and a failure filed under its own scope (a
// repo, or COMMIT_SCOPE) rather than one shared panel-wide error line, as a run every window shows.
export { type ActionFailure, actionBusyIn, actionFailuresIn, COMMIT_SCOPE, dismissFailure } from "./actionRuns";

// The repos THIS tab has a discard running in, from the press until its request answers: the daemon reports the same fact
// sandbox-wide (GitChanges.discarding), and the two are read together (useChanges). A switch starts it clean.
const discards = sandboxRef(() => new Map<string, readonly string[]>());
const discardingHere = (view: ViewScope): readonly string[] => discards.value.get(scopeKey(view)) ?? [];
const setDiscarding = (view: ViewScope, repos: readonly string[]): void => {
    discards.value.set(scopeKey(view), repos);
};

/** What a press said as it was pressed (its label, and the count beside it), which it keeps saying while its work runs. */
export interface PressFace {
    readonly label: string;
    readonly count: number;
    /** A commit pressed in one chat's ship strip. Other chats can have work in the same repository. */
    readonly chatId?: string;
}

/** The repos and original press shared by the commit bar and ship strip while the ledger holds the run. */
export interface CommitPress {
    readonly repos: readonly string[];
    readonly face: PressFace;
    readonly viewKey?: string;
}
// The ledger's key for this sandbox's commit; the ledger stamps it with the sandbox it began on.
export const COMMIT_RUN = `changes/commit`;
const commitRunKey = (view: ViewScope): string => `${COMMIT_RUN}${isShared(view) ? `` : `/${scopeKey(view)}`}`;
const commitPress = (view: ViewScope): CommitPress | undefined => {
    const run = operationAt<void, NoticeModel, CommitPress>(commitRunKey(view));
    return run?.state === `running` ? run.progress : undefined;
};

// One row's diff: `side` is required since a partially staged file has different staged/unstaged content. Unpersisted:
// two full file texts. Filed under the row's revision where it says one (ahead/diffReads.ts).
export interface WorkingRow {
    readonly repo: string;
    readonly path: string;
    readonly side: GitDiffSide;
    readonly revision?: string | undefined;
}

export const fileDiffKey = ({ repo, path, side, revision }: WorkingRow, view: ViewScope = SHARED_SCOPE): unknown[] =>
    rpcKey(`git.fileDiff`, { repo, path, side, ...(!isShared(view) ? { view } : {}) }, UNPERSISTED, ...(revision === undefined ? [] : [revision]));

/** The diffs of the working tree's review, for the panel and the background loader alike. */
export const workingDiffs = (view: ViewScope = SHARED_SCOPE): DiffSource<WorkingRow> => ({
    query: (row) =>
        diffQuery(
            fileDiffKey(row, view),
            () => sandboxRpc.git.fileDiff({ repo: row.repo, path: row.path, side: row.side }, { context: { gitView: view } }),
            row.revision,
        ),
    lot: ({ repo }) => repo,
    // compat(daemon<1.475.0): no route for several diffs in one request; each row is read alone.
    lots: () =>
        supportsRoute(`git.fileDiffs`)
            ? (rows) => sandboxRpc.git.fileDiffs({ repo: rows[0]!.repo, files: rows.map(({ path, side }) => ({ path, side })) }, { context: { gitView: view } })
            : undefined,
});

// Named apart from the composable that reads it, so the loader can warm the same cache entry.
export const changesKey = (view: ViewScope = SHARED_SCOPE): unknown[] => rpcKey(`git.changes`, isShared(view) ? undefined : { view });

export const fetchChanges = async (view: ViewScope = SHARED_SCOPE): Promise<GitChanges> => {
    const answered = readingReview(view);
    const changes = await (isShared(view) ? sandboxRpc.git.changes() : sandboxRpc.git.viewChanges({ view }));
    answered();
    return changes;
};

// Invalidates the change list, its file diffs, and every agent's review: committing or discarding changes what a review
// reads though no ref moved. Fired directly, not left to the throttled file-watcher pass.
const invalidateChanges = (): Promise<void> =>
    Promise.all([...workingReviewKeys, ...agentReviewPrefixes].map((queryKey) => queryClient.invalidateQueries({ queryKey }))).then(() => undefined);

// What an index move makes stale: the list and its file diffs. No agent's review, which reads the tree and the refs alone.
const invalidateStaged = (): Promise<void> =>
    Promise.all(workingReviewKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey }))).then(() => undefined);

// The files under `view` were rewritten here. Stale edit buffers would resurrect discarded ones on save; the tree's whole
// prefix, since its scope is part of its key.
const worktreeRewritten = (view: ViewScope): Promise<void> => {
    dropEditBuffers(view);
    return queryClient.invalidateQueries({ queryKey: rpcPrefix(`workspace.tree`) });
};

// Two target shapes: `paths` are rows the user picked (limited to what's rendered); `scope` is a description
// the daemon resolves itself. Bulk verbs send a scope, so a truncated review can still act on all of it.
const targetBody = (target: GitTarget): GitTarget => {
    const body: GitTarget = {};
    if (target.paths !== undefined) { body.paths = target.paths; }
    if (target.scope !== undefined) { body.scope = target.scope; }
    return body;
};

// Splices the commit's own answer into the cached review; a no-op when the cache is empty, since there's
// nothing yet to splice into. Cancels any in-flight scan first, so a stale read can't overwrite it on arrival.
const applyCommitResult = async (repo: string, result: CommitResult, view: ViewScope): Promise<void> => {
    const queryKey = changesKey(view);
    await queryClient.cancelQueries({ queryKey });
    settledBy(view, repo);
    queryClient.setQueryData<GitChanges>(queryKey, (held) => (held === undefined ? held : spliceRepoChanges(held, repo, result)));
};

// One real commit per group (git can't span repos); stageFirst stages the group's target first when nothing's staged
// yet. Each is a commit run (indexRuns.ts), not one request: a stage-first over a dependency tree outlives the header
// deadline, and the run's guardrail asks before a commit would sweep thousands of files into history.
// No refetch on the happy path — each commit's own answer is spliced in directly; a refusal falls back to a full read.
// Answers whether any repo recorded a commit: a "Commit all" over nothing but scratch stages nothing, and git's
// `committed: false` is then the only sign the typed message went nowhere. `onRecorded` is the press's own ending (the
// box's message cleared), run by the commit's run once a commit is recorded and nothing refused, whether or not the
// surface that pressed is still open, and never once the reader has switched sandbox.
type CommitPressArgs = [groups: readonly RepoTarget[], message: string, stageFirst: boolean, face: PressFace, onRecorded?: () => void];
const commitRepos = async (view: ViewScope, ...[groups, message, stageFirst, face, onRecorded]: CommitPressArgs): Promise<boolean> => {
    let recorded = false;
    const key = commitRunKey(view);
    const current = sandboxScopeGuard();
    const ended = await startOperation<void, NoticeModel, CommitPress>(key, {
        what: t(`workspace.useChanges.committing`),
        progress: { repos: groups.map((group) => group.repo), face, viewKey: scopeKey(view) },
        // The panel draws runBatch failures under COMMIT_SCOPE. The ship strip reads its own run, including across windows.
        failed: t(`workspace.useChanges.commitFailed`),
        // The panel is where a commit ends, and its rows say so: no receipt.
        quiet: true,
        task: async () => {
            // Pressed right after a chip, it commits what the chip staged: behind that move, and not at all if git
            // refused it, which its repository's row says.
            if (!(await indexMoved(view))) {
                return;
            }
            await runBatch(
                groups.map((group) => ({
                    scope: COMMIT_SCOPE,
                    part: group.repo,
                    recorded: true,
                    action: t(`workspace.useChanges.commitFailed`),
                    run: async (): Promise<void> => {
                        let result: CommitResult = { committed: false };
                        try {
                            const run = await runIndexJob(
                                group.repo,
                                stageFirst ? { op: `commit`, message, target: targetBody(group) } : { op: `commit`, message },
                                view,
                            );
                            // A passed commit run carries the commit route's own answer.
                            result = run.result ?? result;
                            recorded ||= result.committed;
                            await applyCommitResult(group.repo, result, view);
                            // Per repository, as git records it: one refused beside it leaves this commit owed its push.
                            if (result.committed && face.chatId !== undefined && current()) {
                                recordSessionCommit(face.chatId, [group.repo]);
                            }
                        } finally {
                            if (current()) {
                                // Its own answer carries the rows as they stand, so there is nothing to take off them.
                                commitEndedIn(view, [group.repo], result.committed && result.changes === undefined ? `recorded` : `settled`);
                            }
                        }
                    },
                    fix: (reason: string): AgentFix =>
                        commitFix({ repo: group.repo, title: t(`workspace.reviewPanel.in`, { action: t(`workspace.useChanges.commitFailed`), repo: group.repo }), reason, message }),
                })),
                () => (actionFailuresIn(view).has(COMMIT_SCOPE) ? invalidateChanges() : Promise.resolve()),
                view,
            );
            const refusal = actionFailuresIn(view).get(COMMIT_SCOPE);
            if (refusal === undefined && recorded && current()) {
                noteCommitted(view);
                onRecorded?.();
            }
            if (face.chatId !== undefined && (refusal !== undefined || !recorded)) {
                throw new Error(refusal?.detail ?? t(`chat.chatShipStrip.nothingCommitted`));
            }
        },
    });
    // A ship strip can be gone by now. Keep its refusal until the next press.
    if (ended !== undefined && (face.chatId === undefined || ended.state !== `failed`) && operationAt(key) === ended) {
        dismissOperation(key);
    }
    return recorded && ended?.state === `done`;
};

// Union of this tab's own in-flight commits and the daemon's; a repo in either is still being recorded. The daemon's word is
// the last read's, so a commit known here to have ended since is not going any more, whatever that read says: the rest of
// the list stood dimmed under a spinner for as long as the next scan took. This tab's own runs to the end of its press,
// past the last repo's commit, since it clears the box and the chip there.
const committingRepos = (held: GitChanges | undefined, local: readonly string[], view: ViewScope): readonly string[] => {
    const ended = commitsEndedIn(view);
    return [...new Set([...local, ...(held?.committing ?? []).filter((repo) => !ended.has(repo))])];
};

// Discards a selection: tracked content resets to HEAD, untracked files are deleted; an empty target discards the whole
// repo.
// A discard waits on its restore point, which can take minutes, and shows nothing in that time, so a press can be made
// twice: after a reload, from a second tab. A repo already being discarded, here or on the daemon's own word, is not sent
// again.
const discardingRepos = (held: GitChanges | undefined, local: readonly string[]): readonly string[] => [
    ...new Set([...local, ...(held?.discarding ?? [])]),
];
const discardGroups = (groups: readonly RepoTarget[], view: ViewScope = SHARED_SCOPE): Promise<void> => {
    const running = discardingRepos(queryClient.getQueryData<GitChanges>(changesKey(view)), discardingHere(view));
    return runBatch(
        groups
            .filter((group) => !running.includes(group.repo))
            .map((group) => ({
                scope: group.repo,
                recorded: true,
                action: t(`workspace.useChanges.discardFailed`),
                run: async (): Promise<void> => {
                    setDiscarding(view, [...discardingHere(view), group.repo]);
                    try {
                        await sandboxRpc.git.discard({ repo: group.repo, ...targetBody(group) }, { context: { gitView: view } });
                    } finally {
                        setDiscarding(
                            view,
                            discardingHere(view).filter((repo) => repo !== group.repo),
                        );
                    }
                },
            })),
        () => Promise.all([worktreeRewritten(view), invalidateChanges()]),
        view,
    );
};

// Ends a halted merge/rebase/cherry-pick/revert left by a terminal; nothing this app runs leaves a repo in
// that state. Checkpointed daemon-side first, since the discarded conflict resolution is real work.
const abortOperation = (repo: string, view: ViewScope = SHARED_SCOPE): Promise<void> =>
    runBatch(
        [
            {
                scope: repo,
                action: t(`workspace.useChanges.abortFailed`),
                run: async (): Promise<void> => {
                    await sandboxRpc.git.abort({ repo }, { context: { gitView: view } });
                },
            },
        ],
        () => Promise.all([worktreeRewritten(view), invalidateChanges()]),
        view,
    );

// The review as this window shows it: the last answer with its own index moves laid over it (indexMoves.ts).
const reviewNow = (view: ViewScope): readonly RepoChanges[] =>
    withMoves(queryClient.getQueryData<GitChanges>(changesKey(view))?.repos ?? [], movesIn(view));

// Sends index moves, shown on the review from the press. One a repository refuses comes off it there, beside the reason.
interface MoveTask {
    readonly repo: string;
    readonly action: string;
    readonly run: () => Promise<void>;
}
const moveIndex = async (moves: readonly IndexMove[], tasks: readonly MoveTask[], view: ViewScope): Promise<void> => {
    if (tasks.length === 0) {
        return;
    }
    const shown = showMoves(view, moves);
    await runIndexMove(
        tasks.map(({ repo, action, run }) => ({
            scope: repo,
            action,
            run: async (): Promise<void> => {
                try {
                    await run();
                } catch (error) {
                    shown.refused(repo);
                    throw error;
                }
            },
        })),
        () => {
            shown.went();
            return invalidateStaged();
        },
        view,
    );
    shown.lift();
};

// Index-only move; the worktree is untouched, so unlike discard nothing needs resetting or refetching.
// A group with an empty path list is dropped, since sending it would read as the whole-repo target. A described target
// (a side, an origin, the whole repo) stages as a run (indexRuns.ts), since it has no size bound and may stop to ask;
// picked paths are bounded by the wire (MAX_ACTION_PATHS) and stay one request, shown as they are pressed.
const stageGroups = (groups: readonly RepoTarget[], staged: boolean, view: ViewScope = SHARED_SCOPE): Promise<void> => {
    const sent = groups.filter((group) => group.paths === undefined || group.paths.length > 0);
    const send = (group: RepoTarget): Promise<unknown> => {
        const target = { repo: group.repo, ...targetBody(group) };
        return staged ? sandboxRpc.git.stage(target, { context: { gitView: view } }) : sandboxRpc.git.unstage(target, { context: { gitView: view } });
    };
    const action = staged ? t(`workspace.useChanges.stageFailed`) : t(`workspace.useChanges.unstageFailed`);
    if (sent.some((group) => group.paths === undefined)) {
        return runBatch(
            sent.map((group) => ({
                scope: group.repo,
                action,
                run: async (): Promise<void> => {
                    await (staged && group.paths === undefined ? runIndexJob(group.repo, { op: `stage`, target: targetBody(group) }, view) : send(group));
                },
            })),
            invalidateStaged,
            view,
        );
    }
    return moveIndex(
        sent.map((group) => ({ repo: group.repo, into: staged, paths: new Set(group.paths) })),
        sent.map((group) => ({ repo: group.repo, action, run: async () => void (await send(group)) })),
        view,
    );
};

// Each embedded repository's gitlink out of the index, its folder kept and left out of saves (GitHub issue #69).
const stopTracking = (repo: string, paths: readonly string[], view: ViewScope = SHARED_SCOPE): Promise<void> => {
    // Acts where the panel's scan read, the active sandbox, as every git verb in this file does.
    const run = (): Promise<void> => sandboxRpc.git.stopTracking({ repo, paths: [...paths] }, { context: { gitView: view } }).then(() => undefined);
    return runBatch([{ scope: repo, action: t(`workspace.useChanges.stopTrackingFailed`), run }], invalidateStaged, view);
};

// An origin chip's reversible move (GitIndexMove.chip): clearing writes back what the daemon remembers that chip
// replaced, lighting stages the origin's unstaged files and remembers. One task per repo, the clear before the light, so
// swapping chips over a file both landed ends with the new chip's staging.
interface ChipMove {
    readonly origin: string | undefined;
    readonly repos: readonly string[];
}
const swapChip = (clear: ChipMove, light: ChipMove, view: ViewScope = SHARED_SCOPE): Promise<void> => {
    const clearIn = clear.origin === undefined ? [] : clear.repos;
    const lightIn = light.origin === undefined ? [] : light.repos;
    const repos = [...new Set([...clearIn, ...lightIn])];
    // Each repository's own order: what is cleared goes back before what is lit is taken.
    const moves = repos.flatMap((repo) => {
        const row = reviewNow(view).find((held) => held.repo === repo);
        const cleared = row === undefined || clear.origin === undefined || !clearIn.includes(repo) ? [] : [chipCleared(view, row, clear.origin)];
        const [after] = row === undefined ? [] : withMoves([row], cleared);
        return after === undefined || light.origin === undefined || !lightIn.includes(repo) ? cleared : [...cleared, chipLit(view, after, light.origin)];
    });
    return moveIndex(
        moves,
        repos.map((repo) => ({
            repo,
            action: lightIn.includes(repo) ? t(`workspace.useChanges.stageFailed`) : t(`workspace.useChanges.unstageFailed`),
            run: async (): Promise<void> => {
                if (clear.origin !== undefined && clearIn.includes(repo)) {
                    await sandboxRpc.git.unstage({ repo, chip: clear.origin }, { context: { gitView: view } });
                }
                if (light.origin !== undefined && lightIn.includes(repo)) {
                    await sandboxRpc.git.stage({ repo, chip: light.origin }, { context: { gitView: view } });
                }
            },
        })),
        view,
    );
};

// Fetches every repo with a remote in one busy span, each failing on its own GitActionResult rather than a
// generic error. Pull and push route through the panel's sync door instead, where a refusal becomes a question.
const fetchRepos = (repos: readonly string[], view: ViewScope = SHARED_SCOPE): Promise<void> =>
    runBatch(
        repos.map((repo) => ({
            scope: repo,
            recorded: true,
            action: t(`workspace.useChanges.fetchFailed`),
            run: async (): Promise<void> => {
                const result = await sandboxRpc.git.fetch({ repo }, { context: { gitView: view } });
                if (!result.ok) {
                    // git's own condensed reason; empty falls through to runBatch's generic fallback message.
                    throw new Error(result.reason);
                }
            },
        })),
        () => Promise.all([invalidateChanges(), queryClient.invalidateQueries({ queryKey: GIT_LOG.every })]),
        view,
    );

// One busy span with one real sync per repo (git can't span remotes); per repo, pull runs before push so a
// push can't be rejected for commits it could have taken first. Flags come straight off each row's ahead/behind.
export interface SyncTarget {
    readonly repo: string;
    readonly pull: boolean; // True when behind upstream; levelled (fast-forward, replay or merge) before any push.
    readonly push: boolean; // True when ahead, or unpublished; sent (and published, if new) after any pull.
}

// Names the verb the repo actually needed ("Push failed", not "Sync"), so a push-only failure isn't misnamed.
const syncAction = (target: SyncTarget): string =>
    target.pull && target.push
        ? t(`workspace.useChanges.syncFailed`)
        : target.push
          ? t(`workspace.useChanges.pushFailed`)
          : t(`workspace.useChanges.pullFailed`);

/**
 * Files a refused push this window did not send (followed after a reload, or sent from another window) against its
 * repository, as its own send's refusal would be filed: the same row, words and fix.
 */
export const filePushRefusal = (run: PushRun, view: ViewScope = SHARED_SCOPE): void => {
    const action = syncAction({ repo: run.repo, pull: false, push: true });
    const fix = pushFix(t(`workspace.reviewPanel.in`, { action, repo: run.repo }), run);
    void fileFailure(view, run.repo, { action, detail: refusalSummary(run), run, fix });
};

export const syncAll = (targets: readonly SyncTarget[], view: ViewScope = SHARED_SCOPE): Promise<void> =>
    runBatch(
        targets.map((target) => ({
            scope: target.repo,
            // A push's verdict the sandbox keeps itself (pushVerdicts.ts); a pull's, only in the record of its run.
            recorded: target.pull,
            action: syncAction(target),
            run: async (): Promise<void> => {
                if (target.pull) {
                    const pulled = await sandboxRpc.git.pull({ repo: target.repo }, { context: { gitView: view } });
                    if (!pulled.ok) {
                        throw new Error(pulled.reason);
                    }
                    // The only sync verb that touches the worktree: fetch and push move refs it never sees.
                    await worktreeRewritten(view);
                }
                if (target.push) {
                    // Followed as a run (usePushRun), not one request, since the pre-push hook can take minutes;
                    // failures carry the run. A ledger run too (sendPush), so every window and a reload see it going.
                    const pushed = await sendPush(target.repo, view, usePushRun(target.repo, view));
                    if (pushed.status !== `passed`) {
                        throw new PushRefused(pushed);
                    }
                }
            },
            // A refused push is about its run; a refused pull, about the conflict git reported before any push went.
            fix: (reason: string, run: PushRun | undefined): AgentFix => {
                const title = t(`workspace.reviewPanel.in`, { action: syncAction(target), repo: target.repo });
                return run === undefined ? syncFix({ repo: target.repo, title, reason, push: target.push }) : pushFix(title, run);
            },
        })),
        () => Promise.all([invalidateChanges(), queryClient.invalidateQueries({ queryKey: GIT_LOG.every })]),
        view,
    );

// Another tab's (or this tab's pre-reload) commit, or a discard pressed somewhere else, ends on the daemon's `landings`
// push, which a commit and a discard send as they start and end: a refused or no-op commit moves no ref, so the ref
// watcher alone would never end "Committing…". This tab's own commit splices in directly. A daemon from the releases
// before that push (it pushes no `git-runs` either, which came with it) is asked every second while one runs.
const COMMIT_WATCH_MS = 1000;

// What is being carried into this tree as a view reads it: the roster's lands, and each that has ended until that view's
// review has answered (or failed) since, the read that shows its files.
const arrivingSince = (answeredAt: number): readonly LandingAgent[] => {
    const going = landingAgents.value;
    const unread = landsEnded.value.filter(({ agent, at }) => answeredAt < at && !going.some((other) => other.id === agent.id));
    return [...going, ...unread.map(({ agent }) => agent)];
};

export function useChanges(view: MaybeRefOrGetter<ViewScope> = SHARED_SCOPE) {
    const press = computed(() => {
        const held = commitPress(toValue(view));
        return (held?.viewKey ?? ``) === scopeKey(toValue(view)) ? held : undefined;
    });
    const { query, error } = useSandboxQuery({
        queryKey: computed(() => changesKey(toValue(view))),
        queryFn: () => fetchChanges(toValue(view)),
        // The gate, not just the invalidations above: with staleTime at 0, opening the panel mid-land would scan on
        // mount alone — the very case this is about. Held data stays on screen under the strip that explains it, and
        // re-enabling is itself a refetch, since stale data fetches the moment a query is allowed to run again.
        enabled: computed(() => !landingNow.value),
        // Reads the cached response rather than closing over the query it configures.
        // allow(product-polling): only for a daemon that does not push a commit's or a discard's end (floorUnlessPushed), and only while one runs
        refetchInterval: (cached) =>
            (commitPress(toValue(view)) === undefined && (cached.state.data?.committing?.length ?? 0) > 0) || (cached.state.data?.discarding?.length ?? 0) > 0
                ? floorUnlessPushed(`git-runs`, COMMIT_WATCH_MS)
                : false,
    });
    rereadCheckoutAsItsAgentWorks(view, () => changesKey(toValue(view)));

    // Also includes repos git couldn't scan (empty lists plus an `error`) and repos that are merely out of sync;
    // both contribute 0 to `count` and the panel splits them into their own rows. Narrowed to the open project
    // (app/projectScope.ts), under which the workspace's own repository is outside every project.
    // With this window's own index moves laid over it until a read has shown them (indexMoves.ts), which is why the
    // read's time is asked for beside its data: a read that answers the same rows again still says it has seen the move.
    const repos = computed<readonly RepoChanges[]>(() => {
        void query.dataUpdatedAt.value;
        return withMoves(query.data.value?.repos ?? [], movesIn(toValue(view))).filter((repo) => withinScope(repo.repo));
    });
    // Agent identities come straight off the response, not the fleet roster, since the roster drops archived agents
    // that a landing still names.
    const originAgents = computed<Readonly<Record<string, OriginAgent>>>(() => query.data.value?.originAgents ?? {});
    // Includes conflicts (they block every commit, so an undercount hides exactly the state needing attention)
    // and rows truncated past the per-repo budget: the count is how much work exists, not how much shipped. Not scratch,
    // which every save leaves out, so the number on a Save press is the number it records (scratchFolders.ts).
    const count = computed(() => repos.value.reduce((total, repo) => total + recordableTotal(repo), 0));
    // What a plain Commit would record across every repo; decides the button's "Commit"/"Commit all" label.
    // Includes truncated staged rows too, since the commit records the whole index, not just what's listed.
    const stagedCount = computed(() => repos.value.reduce((total, repo) => total + repo.staged.length + (repo.truncated?.staged ?? 0), 0));
    // What a clean tree still owes its remotes — the count above says nothing about this half.
    const outgoing = computed(() => outgoingWork(repos.value));
    // Committing rows stay listed (dimmed, verbs disabled) rather than assumed gone before the commit returns.
    const committing = computed<readonly string[]>(() => {
        void query.dataUpdatedAt.value;
        return committingRepos(query.data.value, press.value?.repos ?? [], toValue(view));
    });
    // The same union for a discard: this tab's own press, and the daemon's word that one is running (a reload, a second tab).
    // Rows stay listed meanwhile; the panels say it and hold their presses rather than let a second one through.
    const discarding = computed<readonly string[]>(() => discardingRepos(query.data.value, discardingHere(toValue(view))));
    // Repos whose landed work is still having its generated files written: a Commit there waits for them. The
    // daemon's word alone, kept current by the `landings` push it sends as the writers start and end, so nothing polls.
    const deriving = computed<readonly string[]>(() => (query.data.value?.deriving ?? []).filter((repo) => withinScope(repo)));
    const arriving = computed(() => arrivingSince(Math.max(query.dataUpdatedAt.value, query.errorUpdatedAt.value)));

    return {
        repos,
        originAgents,
        count,
        committing,
        discarding,
        deriving,
        // This tab's commit while it runs, the press as pressed included.
        press,
        stagedCount,
        outgoing,
        // A read is in flight: what the refresh control spins on. True for background refreshes too, so nothing that
        // decides what the panel SAYS may read it — see `loaded`.
        fetching: query.isFetching,
        // An answer has landed and is still held. The panel's empty line is a claim about the tree ("No uncommitted
        // changes."), so it waits for this rather than for `fetching` to fall: a workspace being written to invalidates
        // this query about once a second (systemEvents' CHANGES_REFRESH_MS), which would otherwise blink the settled
        // answer back to the waiting line at that cadence.
        loaded: computed(() => query.data.value !== undefined),
        // Already-phrased line for a land in flight, or undefined. Everything below it in the panel is a claim about
        // the tree, and while this is set the tree is being written, so the claims yield to it rather than sit beside
        // it: what is listed is the tree BEFORE the land, by design, since the review deliberately doesn't rescan
        // mid-land.
        landing: computed(() => landingLineOf(arriving.value.map((agent) => agent.title))),
        // The sessions behind `landing`, for the chips their work will wear.
        arriving,
        error,
        refresh: query.refetch,
        commitRepos: (...pressed: CommitPressArgs) => commitRepos(toValue(view), ...pressed),
        discardGroups: (groups: readonly RepoTarget[]) => discardGroups(groups, toValue(view)),
        abortOperation: (repo: string) => abortOperation(repo, toValue(view)),
        stageGroups: (groups: readonly RepoTarget[], staged: boolean) => stageGroups(groups, staged, toValue(view)),
        stopTracking: (repo: string, paths: readonly string[]) => stopTracking(repo, paths, toValue(view)),
        // Resolves once every move pressed here is in the index: false when the last was refused.
        indexMoved: () => indexMoved(toValue(view)),
        swapChip: (clear: ChipMove, light: ChipMove) => swapChip(clear, light, toValue(view)),
        fetchRepos: (repoIds: readonly string[]) => fetchRepos(repoIds, toValue(view)),
        syncAll: (targets: readonly SyncTarget[]) => syncAll(targets, toValue(view)),
        actionBusy: computed(() => actionBusyIn(toValue(view))),
        // Keyed by repo id (the per-repo verbs) or COMMIT_SCOPE, the panel renders each one where it happened.
        failures: computed(() => actionFailuresIn(toValue(view))),
        dismissFailure: (scope: string) => dismissFailure(scope, toValue(view)),
    };
}
