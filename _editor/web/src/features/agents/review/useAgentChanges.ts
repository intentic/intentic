import { t } from "@intentic/ui/i18n";
import { isTestPath } from "@intentic/sandbox-contract/text/path-refs";
import type { AgentSpan, AgentSummary, LandConflictReason, LandMode, LandResult } from "@intentic/sandbox-contract/schemas/agents";
import type { WorkspaceModule, AgentChange, AgentChanges, AgentRepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { sandboxRef } from "@intentic/extension-api";
import { reviewFileVersion, reviewPassOf } from "../../../models/fleet/board/reviewMarks";
import type { NoticeModel } from "@intentic/ui/async";
import { computed, onScopeDispose, watch, type Ref } from "vue";
import { queryClient, UNPERSISTED } from "../../../lib/queryPersistence";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { rpcKey, rpcKeyAt } from "../../../lib/queryKeys";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { type Operation, type RunOptions, useOperations } from "../../../workbench/operations/operations";
import {
    agentWork,
    askAgentToResolve,
    copyAgentIgnored,
    deleteAgentScratch,
    discardAgent,
    settleAgent,
    includeAgentScratch,
    invalidateAgentAction,
    landAgent,
    nothingLanded,
    type ResolveAsk,
} from "../../../models/fleet/agentActions";
import { turnInFlight } from "../../../models/agent-status/agentStatus-standing";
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
// and viewed progress.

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

// Module-local; wraps the query above so the panel below is its only caller.
const agentFileDiff = (agentId: string, repo: string, path: string, at?: string): Promise<FileDiff> =>
    queryClient.fetchQuery(agentFileDiffQuery(agentId, repo, path, at));

// Totals files and +/- lines for a subset of rows; feeds the header's code/test split chips.
const statOf = (subset: readonly AgentReviewFile[]): { files: number; additions: number; deletions: number } => ({
    files: subset.length,
    additions: subset.reduce((total, file) => total + (file.change.additions ?? 0), 0),
    deletions: subset.reduce((total, file) => total + (file.change.deletions ?? 0), 0),
});

// Agents whose land conflict the user has handed back to them, from the press until the turn it started is over.
const askedByAgent = sandboxRef<ReadonlySet<string>>(() => new Set());
// Agents whose fix was pressed while a turn of theirs ran: asked when that turn ends rather than said into it, since a
// rebase steered into the middle of other work would derail both. Held in this window, like `askedByAgent`.
const fixAfterTurn = sandboxRef<ReadonlySet<string>>(() => new Set());
const without = (set: Ref<ReadonlySet<string>>, id: string): void => {
    if (!set.value.has(id)) {
        return;
    }
    const next = new Set(set.value);
    next.delete(id);
    set.value = next;
};
const forgetAsk = (id: string): void => without(askedByAgent, id);

// Hands a land conflict back to the agent, marked asked on the press and unmarked once the press turns out to start no
// turn; a refusal (e.g. a stale report) is thrown, for the press to keep as its failure like any other.
// `send`: the press's own way of asking (Keep deleted commits the owner's deletion first).
const askToResolve = async (id: string, send: () => Promise<ResolveAsk> = () => askAgentToResolve(id)): Promise<void> => {
    askedByAgent.value = new Set(askedByAgent.value).add(id);
    let ask: ResolveAsk = { kind: `dropped` };
    try {
        ask = await send();
    } finally {
        if (ask.kind !== `sent`) {
            forgetAsk(id);
        }
    }
    // A press that found nothing left and put the card right is not a declined mutation: it takes the same
    // floating receipt the board gives it, rather than this panel's error line.
    if (ask.kind === `settled`) {
        useNotifications().say(ask.why);
    }
    if (ask.kind === `refused`) {
        throw new Error(ask.why);
    }
};

// The two presses that end a review's work and tell the reader how, wherever they are: what each says, and the sandbox
// call it makes. Discard takes the branch and worktree away; settle records work somebody already brought in by hand as
// landed, writing nothing.
const FINISHES = {
    discard: {
        press: discardAgent,
        what: (name: string) => t(`agents.useAgentChanges.discarding`, { name }),
        done: (name: string) => () => t(`agents.useAgentChanges.discarded`, { name }),
        failed: () => t(`agents.useAgentChanges.discardFailed`),
    },
    settle: {
        press: settleAgent,
        what: (name: string) => t(`agents.useAgentChanges.settling`, { name }),
        done: (name: string) => () => t(`agents.useAgentChanges.settled`, { name }),
        failed: () => t(`agents.useAgentChanges.settleFailed`),
    },
} as const;

// What one of them needs of the review it is pressed in: the agent and its box, read at the press; its name; and the
// review's own ledger, which holds one press at a time.
interface Finishing {
    readonly agentId: Ref<string>;
    readonly reach: Ref<string | undefined>;
    readonly name: () => string;
    readonly act: (
        tag: string,
        options: { readonly what: string; readonly done: () => string; readonly failed: string; readonly quiet: boolean; readonly task: () => Promise<void> },
    ) => Promise<unknown>;
}

// Each press, not quiet, like a land: a reader who left should hear how it ended.
const finisherOf =
    (review: Finishing) =>
    (how: keyof typeof FINISHES) =>
    async (): Promise<void> => {
        const id = review.agentId.value;
        const box = review.reach.value;
        const called = review.name();
        const words = FINISHES[how];
        await review.act(how, {
            what: words.what(called),
            done: words.done(called),
            failed: words.failed(),
            quiet: false,
            task: async () => {
                await words.press(id, box);
                await invalidateAgentAction(id, box);
            },
        });
    };

// Empty agentId means no review yet (draft agent, or one the roster hasn't resolved); the query below stays
// disabled until it does.
// `at` is this agent's sandbox (undefined = active). Reads, land and discard cross sandboxes by id;
// askResolve/setAutoLand/archive use the local fleet store, active sandbox only. `agent` is the caller's resolved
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
    const additions = computed(() => files.value.reduce((total, file) => total + (file.change.additions ?? 0), 0));
    const deletions = computed(() => files.value.reduce((total, file) => total + (file.change.deletions ?? 0), 0));
    // Splits rows via the contract's isTestPath, so the header can show code vs. test proof separately.
    const codeStat = computed(() => statOf(files.value.filter((file) => !isTestPath(file.change.path))));
    const testStat = computed(() => statOf(files.value.filter((file) => isTestPath(file.change.path))));

    // One file's diff via the shared cached read above, so a row the loader already warmed opens without a round trip.
    const fileDiff = (repo: string, path: string): Promise<FileDiff> => agentFileDiff(agentId.value, repo, path);

    // The reader's marks, each held against the version of the diff it was given to (reviewMarks).
    const pass = reviewPassOf(agentId, files);

    // The presses on this agent's work, kept in the ledger under the card rather than in this view: a land runs to
    // the end of the daemon's apply (minutes on a large branch) with no deadline, and the reader who opens another
    // agent meanwhile must come back to it still landing, the press still held, and its end. One at a time, as the
    // daemon allows; the card's own `landing` holds them too, which is a land started from the board or another window
    // (the board's provisional claim draws it from the press).
    const work = useOperations<LandResult | undefined>(() => `${agentWork(agentId.value, reach.value)}/review`);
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

    // Whether the user asked the agent to resolve: exactly as long as the turn it started (drawn from the press), however
    // often the report is re-read while the agent rebases.
    const asked = computed(() => askedByAgent.value.has(agentId.value));
    const inTurn = computed(() => {
        const card = useAgents().agentById(agentId.value);
        return card !== undefined && turnInFlight(card);
    });
    watch(inTurn, (live, was) => {
        if (was && !live) {
            forgetAsk(agentId.value);
        }
    });
    const fixQueued = computed(() => fixAfterTurn.value.has(agentId.value));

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
        // askResolve gives a press that found nothing left, rather than this panel's error line. Said out loud because
        // the rows below are read off the branch and don't move, so silence here reads as "it worked". A reader who
        // left this review meanwhile has heard it already, as the land's receipt (`done` above).
        if (present && agentId.value === id && outcome?.value?.landed === true && !outcome.value.changed) {
            useNotifications().say(nothingLanded());
        }
    };

    // This agent's auto-land override (null = inherit the sandbox setting); a press like the others, so a refusal
    // surfaces in the panel's error line.
    const setAutoLand = async (autoLand: boolean | null): Promise<void> => {
        const id = agentId.value;
        await act(`auto-land`, {
            what: t(`agents.useAgentChanges.changingAutoLand`, { name: name() }),
            failed: t(`agents.useAgentChanges.autoLandFailed`),
            task: () => useAgents().setAutoLand(id, autoLand),
        });
    };

    // Hands the conflict to the agent (askToResolve); a refusal surfaces through actionError like any other.
    const askResolve = async (): Promise<void> => {
        const id = agentId.value;
        await act(`resolve`, {
            what: t(`agents.useAgentChanges.askingResolve`, { name: name() }),
            failed: t(`agents.useAgentChanges.askResolveFailed`),
            task: () => askToResolve(id),
        });
    };

    // The two answers to a land held by the owner's own deletion (ownerHoldActions), as the board card offers them.
    const keepDeletedFiles = async (owner: OwnerHold, mainBranch: string | undefined): Promise<void> => {
        const id = agentId.value;
        await act(`resolve`, {
            what: t(`agents.useAgentChanges.askingResolve`, { name: name() }),
            failed: t(`agents.useAgentChanges.askResolveFailed`),
            task: () => askToResolve(id, () => keepDeleted(id, owner, mainBranch)),
        });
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

    // The header's fix press: asks now, or, while a turn runs, once it has ended.
    const fixConflicts = (): Promise<void> => {
        if (!inTurn.value) {
            return askResolve();
        }
        fixAfterTurn.value = new Set(fixAfterTurn.value).add(agentId.value);
        return Promise.resolve();
    };
    const cancelFix = (): void => without(fixAfterTurn, agentId.value);
    // Re-read when it fires, since a second review of the same agent may already have taken the queued ask.
    watch(
        [inTurn, fixQueued],
        ([live, queued]) => {
            const id = agentId.value;
            if (!live && queued && fixAfterTurn.value.has(id)) {
                without(fixAfterTurn, id);
                void askResolve();
            }
        },
        { immediate: true },
    );

    const finish = finisherOf({ agentId, reach, name, act });

    // Scratch the review named: carried with the work from the next land on, or deleted from the copy.
    const includeScratch = async (repo: string, paths: readonly string[]): Promise<void> => {
        const id = agentId.value;
        const box = reach.value;
        await act(`scratch`, {
            what: t(`agents.useAgentChanges.includingScratch`, { name: name() }),
            failed: t(`agents.useAgentChanges.includeScratchFailed`),
            task: async () => {
                await includeAgentScratch(id, repo, paths, box);
                await invalidateAgentAction(id, box);
            },
        });
    };
    const deleteScratch = async (repo: string, paths: readonly string[]): Promise<void> => {
        const id = agentId.value;
        const box = reach.value;
        await act(`scratch`, {
            what: t(`agents.useAgentChanges.deletingScratch`, { name: name() }),
            failed: t(`agents.useAgentChanges.deleteScratchFailed`),
            task: async () => {
                await deleteAgentScratch(id, repo, paths, box);
                await invalidateAgentAction(id, box);
            },
        });
    };

    // Ignored outputs the review named, copied into the main tree one repository at a time; nothing is staged.
    const copyIgnored = async (groups: readonly { readonly repo: string; readonly paths: readonly string[] }[]): Promise<void> => {
        const id = agentId.value;
        const box = reach.value;
        await act(`ignored`, {
            what: t(`agents.useAgentChanges.copyingIgnored`, { name: name() }),
            failed: t(`agents.useAgentChanges.copyIgnoredFailed`),
            task: async () => {
                for (const group of groups) {
                    // one repository at a time, as the daemon copies
                    await copyAgentIgnored(id, group.repo, group.paths, box);
                }
                await invalidateAgentAction(id, box);
            },
        });
    };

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
        additions,
        deletions,
        codeStat,
        testStat,
        // A read is in flight: what a spinner rides on. True for background refreshes too, so nothing deciding what the
        // panel SAYS may read it — see `loaded`.
        fetching: query.isFetching,
        // What the panel has of this agent's diff. Its waits and empty sentences are claims about the branch, so they wait
        // for an answer, not for a read: the same watcher batch that refreshes the workspace review invalidates every
        // agent diff beside it (systemEvents), about once a second while files land.
        loaded,
        error,
        refresh: query.refetch,
        fileDiff,
        // marks, viewed, changed, viewedCount, setViewed. History rows are keyed alike but are not in `files`: the panel
        // reads them against `marks` itself.
        ...pass,
        land,
        setAutoLand,
        askResolve,
        keepDeletedFiles,
        restoreDeletedFiles,
        fixConflicts,
        cancelFix,
        fixQueued,
        discard: finish(`discard`),
        settle: finish(`settle`),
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
