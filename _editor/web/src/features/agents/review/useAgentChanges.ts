import { t } from "@intentic/ui/i18n";
import { isTestPath } from "@intentic/sandbox-contract/text/path-refs";
import type { AgentSpan, AgentSummary, LandConflictReason, LandMode, LandResult } from "@intentic/sandbox-contract/schemas/agents";
import type { WorkspaceModule, AgentChange, AgentChanges, AgentRepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { reviewFileVersion, reviewPassOf } from "../../../models/fleet/board/reviewMarks";
import type { NoticeModel } from "@intentic/ui/async";
import { computed, onScopeDispose, type Ref } from "vue";
import { UNPERSISTED } from "../../../lib/queryPersistence";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { rpcKey, rpcKeyAt } from "../../../lib/queryKeys";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { type Operation, type RunOptions, useOperations } from "../../../workbench/operations/operations";
import {
    copyAgentIgnored,
    deleteAgentScratch,
    discardAgent,
    settleAgent,
    includeAgentScratch,
    invalidateAgentAction,
    landAgent,
    nothingLanded,
} from "../../../models/fleet/agentActions";
import { cancelQueuedFix, inTurnOf, queuePress, resolvePress, reviewWork, useFixStanding } from "./queuedFix";
import { landedAway } from "../fleet/agentStatus-land";
import { agentBlockers, blockersOf } from "../../../models/conversations/review/conflictResolution";
import { useAgents } from "../../../models/fleet/useAgents";
import { commitOnly, keepDeleted, restoreAndLand } from "../../../models/fleet/ownerHoldActions";
import { asksFirst, cleared } from "../../../models/fleet/presses/foreignPress";
import type { OwnerHold } from "../../../models/conversations/review/ownerHold";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { landsOnto } from "../../../models/fleet/branches/branchLanding";

// Per-agent review of what a worktree has that main does not (agents.diff): one flat set per repo, no
// staged/unstaged split. `landed` is read off the tree; committed files drop into `absorbed`. Land/discard replace
// commit/discard; this composable also reads the presses' busy/error state from the ledger, the last land's conflicts,
// and the reader's marks.

// One row of the review, flattened from per-repo groups so selection, keyboard nav, and viewed-state can address a
// file by a single key. Key is JSON, not a delimiter, since repo id and path could collide on any separator.
export interface AgentReviewFile {
    readonly repo: string;
    readonly change: AgentChange;
    readonly key: string;
    // Repo-qualified path, as shown in tooltips, tabs, and diff headers.
    readonly label: string;
    // The version of this file's diff the row shows (reviewFileVersion): what a reviewed mark is held against, so a mark
    // given to an earlier version no longer counts.
    readonly version: string;
    // Why the last land refused this file, if it did (see LandConflictReason); undefined for unblocked rows.
    readonly blocked: LandConflictReason | undefined;
    // Commit carrying this file; set only on history rows, never on a reviewable (still-differing) one.
    readonly carriedBy?: { readonly sha: string; readonly short: string; readonly repo: string } | undefined;
}

const reviewFileKey = (repo: string, path: string): string => JSON.stringify([repo, path]);

// The conflict report's one press over files a Sandbox page wrote (conflictResolution's settingsOrigin): exactly those
// root-repo paths, committed as they stand before the land runs again. Held as the owner's own edits, such a land once
// took three Accepts, a trip to Changes and a redo. Nothing to do for none, which is every other land.
const commitSettings = (paths: readonly string[], at: string | undefined): Promise<void> => commitOnly(`root`, paths, `Settings: saved before landing`, at);

// Named apart from the composable that reads it, so the background loader and the panel warm the same cache entry
// rather than parallel ones.
// `at` names the sandbox the agent is in; undefined means the active one, same convention as agentActions. The key
// encodes it too, since agent ids are per-sandbox and could otherwise collide across boxes.
export const agentChangesKey = (agentId: string, at?: string): unknown[] =>
    at === undefined ? rpcKey(`agents.diff`, { id: agentId }) : rpcKeyAt(at, `agents.diff`, { id: agentId });

export const fetchAgentChanges = (agentId: string, at?: string): Promise<AgentChanges> =>
    sandboxRpc.agents.diff({ id: agentId }, { context: { at } });

// Warmed and clicked reads share one entry; whatever makes the review stale drops these with it (agentReviewKeys).
// UNPERSISTED: a diff is two full file texts.
export const agentFileDiffKey = (agentId: string, repo: string, path: string, at?: string): unknown[] =>
    at === undefined
        ? rpcKey(`agents.fileDiff`, { id: agentId, repo, path }, UNPERSISTED)
        : rpcKeyAt(at, `agents.fileDiff`, { id: agentId, repo, path }, UNPERSISTED);

// staleTime Infinity: only a write invalidates a diff, and writes already do so; gcTime bounds memory.
export const AGENT_FILE_DIFF_OPTIONS = {
    staleTime: Infinity,
    gcTime: 5 * 60 * 1000,
    // No retry: a read-ahead must not multiply requests against a struggling daemon.
    retry: false as const,
};

export const readAgentFileDiff = (agentId: string, repo: string, path: string, at?: string): Promise<FileDiff> =>
    sandboxRpc.agents.fileDiff({ id: agentId, repo, path }, { context: { at } });

// Named apart from the fetch call so the background loader can be handed the query directly.
export const agentFileDiffQuery = (agentId: string, repo: string, path: string, at?: string) => ({
    queryKey: agentFileDiffKey(agentId, repo, path, at),
    queryFn: () => readAgentFileDiff(agentId, repo, path, at),
    ...AGENT_FILE_DIFF_OPTIONS,
});

// Empty agentId means no review yet (draft agent, or one the roster hasn't resolved); the query below stays
// disabled until it does.
// `at` is this agent's sandbox (undefined = active). Reads, land and discard cross sandboxes by id;
// fixConflicts/archive use the local fleet store, active sandbox only. `agent` is the caller's resolved
// roster entry: `land` measures its rung from it, the presses name it, and its `landing` holds them.
// What a land that moved something says: a branch start's commits onto its branch rather than reaching the workspace.
const landedLine = (called: string, branches: AgentSummary[`branches`]): string => {
    const onto = landsOnto(branches);
    return onto === undefined ? t(`agents.useAgentChanges.landed`, { name: called }) : t(`agents.branchStart.committed`, { name: called, branch: onto });
};

export function useAgentChanges(
    agentId: Ref<string>,
    at?: Ref<string | undefined>,
    agent?: Ref<(Pick<AgentSummary, `landedPresence` | `branches`> & { readonly title?: string; readonly status?: string }) | undefined>,
) {
    const reach = computed(() => at?.value);
    const { query, error, loaded } = useSandboxQuery(
        {
            ...rpcQuery(`agents.diff`, () => ({ id: agentId.value }), { at: reach }),
            enabled: computed(() => agentId.value !== ``),
        },
        reach,
    );

    const repos = computed<readonly AgentRepoChanges[]>(() => query.data.value?.repos ?? []);

    // Files the user already committed (no row for them); otherwise an empty list looks like no work happened.
    const absorbed = computed(() => query.data.value?.absorbed ?? 0);

    // Repos whose checkout the conversation left on a branch of its own. What the rows below are read from is then this
    // conversation's branch as it was last left, not the live checkout, and nothing here says so on its own.
    const elsewhere = computed(() => query.data.value?.elsewhere ?? []);

    // What this conversation's copy keeps out of every land because it looks like scratch, per repo; never a row above.
    const scratch = computed(() => query.data.value?.scratch ?? []);

    // What it wrote that the repository's ignore rules exclude, per repo: no land carries it, so it is copied over apart.
    const ignored = computed(() => query.data.value?.ignored ?? []);

    // Per-repo package layout from the diff, not /workspace/modules: a new package may exist only in the worktree.
    const modulesByRepo = computed<ReadonlyMap<string, readonly WorkspaceModule[]>>(
        () => new Map(repos.value.map((group) => [group.repo, group.modules])),
    );
    const modulesOf = (repo: string): readonly WorkspaceModule[] => modulesByRepo.value.get(repo) ?? [];

    // From the daemon's query, not a local land call: the failing land is often automatic, so the panel opens cold.
    const conflicts = computed<LandResult[`conflicts`]>(() => query.data.value?.conflicts);
    // Keyed on (repo, path), like review rows; a repo-qualified label could collide on one unlucky filename.
    const blockedBy = computed(
        () => new Map(blockersOf(conflicts.value).map((blocker) => [reviewFileKey(blocker.repo, blocker.path), blocker.reason])),
    );

    const files = computed<readonly AgentReviewFile[]>(() =>
        repos.value.flatMap((group) =>
            group.changes.map((change) => {
                const key = reviewFileKey(group.repo, change.path);
                return {
                    repo: group.repo,
                    change,
                    key,
                    label: group.repo === `root` ? change.path : `${group.repo}/${change.path}`,
                    version: reviewFileVersion(change),
                    blocked: blockedBy.value.get(key),
                };
            }),
        ),
    );
    const count = computed(() => files.value.length);
    // What "Land now" would still apply to; zero once everything has landed.
    const pending = computed(() => files.value.filter((file) => !file.change.landed));
    // Rows the refusal names, derived from current rows so a reverted path is never still counted as blocked.
    const blocked = computed(() => files.value.filter((file) => file.blocked !== undefined));
    // How many of the refused paths a rebase in the agent's own copy can clear: what "Fix conflicts" offers to.
    const fixable = computed(() => agentBlockers(blockersOf(conflicts.value)).length);
    // How many rows are tests, by the contract's isTestPath, so the list can offer code and tests apart.
    const testCount = computed(() => files.value.filter((file) => isTestPath(file.change.path)).length);

    // The presses on this agent's work, kept in the ledger under the card rather than in this view: a land runs to
    // the end of the daemon's apply (minutes on a large branch) with no deadline, and the reader who opens another
    // agent meanwhile must come back to it still landing, the press still held, and its end. One at a time, as the
    // daemon allows; the card's own `landing` holds them too, which is a land started from the board or another window
    // (the board's provisional claim draws it from the press).
    const work = useOperations<LandResult | undefined>(() => reviewWork(agentId.value, reach.value));
    const actionBusy = computed(() => work.busy.value || agent?.value?.status === `landing`);
    // Whether this review is still on screen, for what only its reader is told.
    let present = true;
    onScopeDispose(() => {
        present = false;
    });
    // The newest press speaks for the panel's one error line: a later press clears an earlier one's failure.
    const actionError = computed(() => work.all.value.at(-1)?.failure);
    const name = (): string => agent?.value?.title ?? t(`agents.agentStatus.untitledAgent`);
    // `tag` names the act, which `resolving` reads; quiet unless said otherwise, since most ends show on the review.
    const act = async (
        tag: string,
        options: Omit<RunOptions<LandResult | undefined, NoticeModel>, `tag` | `task`> & { readonly task: () => Promise<LandResult | void> },
    ): Promise<Operation<LandResult | undefined> | undefined> => {
        // A land or discard of somebody else's conversation asks first (foreignPress), before anything is written or drawn.
        if (actionBusy.value || ((tag === `land` || tag === `discard`) && asksFirst(agentId.value, reach.value) && !(await cleared(tag, agentId.value, reach.value)))) {
            return undefined;
        }
        return work.run(tag, { quiet: true, ...options, tag, task: async () => (await options.task()) ?? undefined });
    };

    // Paths a `merge` land left with conflict markers, for the panel to hand back to the user to finish: carried by
    // that land's answer, which nothing can ask for again, until a later land or a discard says otherwise.
    const resolving = computed<LandResult[`resolving`]>(() => {
        const last = work.all.value.findLast((operation) => operation.tag === `land` || operation.tag === `discard`);
        return last?.tag === `land` && last.state === `done` ? last.value?.resolving : undefined;
    });

    // Whether the user asked the agent to resolve: exactly as long as the turn it started (drawn from the press, or the
    // sandbox's queued fix that asked), however often the report is re-read while the agent rebases. The mark comes down
    // with that turn wherever the reader is (queuedFix's runner, or the sandbox), so a review opened after it ended
    // offers Fix and Land again.
    const fixStanding = useFixStanding(() => agentId.value, () => reach.value);
    const asked = fixStanding.asked;
    const fixQueued = fixStanding.queued;

    // True when landedPresence shows landed work missing from the tree (e.g. discarded post-land), so `land` uses
    // `cumulative` rather than an emptied `outstanding`. Not when an agent took it out on purpose (offerReland): a plain
    // land then carries only the new work, and putting the rest back is the explicit Land again.
    const missing = computed(() => agent?.value !== undefined && landedAway(agent.value)?.offerReland === true);
    // `force` answers the mid-write warning prompt; a parked turn needs none. `settings`: root-repo files a Sandbox page
    // wrote that refused the last land, committed first in the same press (commitSettings).
    // Not quiet: its end is the one a reader who left wants to hear about wherever they are.
    const land = async (mode: LandMode = `check`, span?: AgentSpan, force = false, settings: readonly string[] = []): Promise<void> => {
        const id = agentId.value;
        const box = reach.value;
        const called = name();
        const rung: AgentSpan = span ?? (missing.value ? `cumulative` : `outstanding`);
        const outcome = await act(`land`, {
            what: t(`agents.useAgentChanges.landing`, { name: called }),
            failed: t(`agents.useAgentChanges.landFailed`),
            quiet: false,
            done: (result) =>
                result === undefined || result.held === true
                    ? undefined
                    : !result.landed
                      ? t(`agents.useAgentChanges.landBlocked`, { name: called })
                      : result.changed
                        ? landedLine(called, agent?.value?.branches)
                        : nothingLanded(),
            task: async () => {
                await commitSettings(settings, box);
                const result = await landAgent(id, mode, rung, force, box);
                await invalidateAgentAction(id, box);
                return result;
            },
        });
        // A land that carried nothing is an outcome, not a declined mutation: it takes the same floating receipt
        // a fix press that found nothing left gives, rather than this panel's error line. Said out loud because
        // the rows below are read off the branch and don't move, so silence here reads as "it worked". A reader who
        // left this review meanwhile has heard it already, as the land's receipt (`done` above).
        if (present && agentId.value === id && outcome?.value?.landed === true && !outcome.value.changed) {
            useNotifications().say(nothingLanded());
        }
    };

    // The two answers to a land held by the owner's own deletion (ownerHoldActions), as the board card offers them.
    const keepDeletedFiles = async (owner: OwnerHold, mainBranch: string | undefined): Promise<void> => {
        const id = agentId.value;
        await act(`resolve`, resolvePress(id, name(), () => keepDeleted(id, owner, mainBranch)));
    };
    const restoreDeletedFiles = async (owner: OwnerHold): Promise<void> => {
        const id = agentId.value;
        const called = name();
        await act(`land`, {
            what: t(`agents.useAgentChanges.landing`, { name: called }),
            failed: t(`agents.useAgentChanges.landFailed`),
            quiet: false,
            done: (result) => (result?.landed === true ? t(`agents.useAgentChanges.landed`, { name: called }) : undefined),
            task: () => restoreAndLand(id, owner, reach.value),
        });
    };

    // The header's fix press: hands the conflict to the agent now, or, while a turn runs, once it has ended. The queued
    // ask is sent by the sandbox (or queuedFix's runner, for one that does not hold it), not by this review, which the
    // reader may have left by the time the turn ends; a refusal of either shows on the error line like any press.
    const fixConflicts = async (): Promise<void> => {
        const id = agentId.value;
        await act(`resolve`, inTurnOf(id) ? queuePress(reach.value, id, name()) : resolvePress(id, name()));
    };
    const cancelFix = (): void => cancelQueuedFix(reach.value, agentId.value, fixStanding.fix.value);

    // A press on the branch itself: made on the agent and box open as it is pressed, whose reads are stale once it is done.
    const onBranch = async (
        tag: string,
        { press, ...words }: { readonly what: string; readonly failed: string; readonly done?: () => string; readonly quiet?: boolean; readonly press: (id: string, box: string | undefined) => Promise<unknown> },
    ): Promise<void> => {
        const id = agentId.value;
        const box = reach.value;
        await act(tag, {
            ...words,
            task: async () => {
                await press(id, box);
                await invalidateAgentAction(id, box);
            },
        });
    };

    // The two presses that end a review's work, not quiet, like a land: a reader who left should hear how it ended.
    // Discard takes the branch and worktree away; settle records work somebody already brought in by hand as landed,
    // writing nothing.
    const discard = (): Promise<void> => {
        const called = name();
        return onBranch(`discard`, {
            what: t(`agents.useAgentChanges.discarding`, { name: called }),
            done: () => t(`agents.useAgentChanges.discarded`, { name: called }),
            failed: t(`agents.useAgentChanges.discardFailed`),
            quiet: false,
            press: discardAgent,
        });
    };
    const settle = (): Promise<void> => {
        const called = name();
        return onBranch(`settle`, {
            what: t(`agents.useAgentChanges.settling`, { name: called }),
            done: () => t(`agents.useAgentChanges.settled`, { name: called }),
            failed: t(`agents.useAgentChanges.settleFailed`),
            quiet: false,
            press: settleAgent,
        });
    };

    // Scratch the review named: carried with the work from the next land on, or deleted from the copy.
    const includeScratch = (repo: string, paths: readonly string[]): Promise<void> =>
        onBranch(`scratch`, {
            what: t(`agents.useAgentChanges.includingScratch`, { name: name() }),
            failed: t(`agents.useAgentChanges.includeScratchFailed`),
            press: (id, box) => includeAgentScratch(id, repo, paths, box),
        });
    const deleteScratch = (repo: string, paths: readonly string[]): Promise<void> =>
        onBranch(`scratch`, {
            what: t(`agents.useAgentChanges.deletingScratch`, { name: name() }),
            failed: t(`agents.useAgentChanges.deleteScratchFailed`),
            press: (id, box) => deleteAgentScratch(id, repo, paths, box),
        });

    // Ignored outputs the review named, copied into the main tree one repository at a time, as the daemon copies;
    // nothing is staged.
    const copyIgnored = (groups: readonly { readonly repo: string; readonly paths: readonly string[] }[]): Promise<void> =>
        onBranch(`ignored`, {
            what: t(`agents.useAgentChanges.copyingIgnored`, { name: name() }),
            failed: t(`agents.useAgentChanges.copyIgnoredFailed`),
            press: async (id, box) => {
                for (const group of groups) {
                    await copyAgentIgnored(id, group.repo, group.paths, box);
                }
            },
        });

    // Finishing with an agent rather than its work, the panel's counterpart to the board's archive action; the diff
    // still renders after archiving (re-read from the branch).
    const archive = async (): Promise<void> => {
        const id = agentId.value;
        await act(`archive`, {
            what: t(`agents.useAgentChanges.archiving`, { name: name() }),
            failed: t(`agents.useAgentChanges.archiveFailed`),
            task: () => useAgents().archive([id]),
        });
    };

    return {
        repos,
        modulesOf,
        files,
        count,
        absorbed,
        elsewhere,
        scratch,
        ignored,
        // The review as last answered, for a field only one reader needs (the panel's `outside`): read there rather
        // than wrapped here, where every derived field is one more closure in an already long composable.
        review: query.data,
        pending,
        blocked,
        fixable,
        testCount,
        // A read is in flight: what a spinner rides on. True for background refreshes too, so nothing deciding what the
        // panel SAYS may read it — see `loaded`.
        fetching: query.isFetching,
        // What the panel has of this agent's diff. Its waits and empty sentences are claims about the branch, so they wait
        // for an answer, not for a read: the same watcher batch that refreshes the workspace review invalidates every
        // agent diff beside it (systemEvents), about once a second while files land.
        loaded,
        error,
        // The reader's marks, each held against the version of the diff it was given to (reviewMarks).
        ...reviewPassOf(agentId, reach),
        land,
        keepDeletedFiles,
        restoreDeletedFiles,
        fixConflicts,
        cancelFix,
        fixQueued,
        discard,
        settle,
        includeScratch,
        deleteScratch,
        copyIgnored,
        archive,
        conflicts,
        resolving,
        asked,
        actionBusy,
        actionError,
    };
}
