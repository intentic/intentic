import type { WorkspaceModule, AgentHistoryCommit } from "@intentic/sandbox-contract/schemas/git/git";
import { computed, type MaybeRefOrGetter, type Ref, toValue } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import type { AgentReviewFile } from "../review/useAgentChanges";
import { reviewFileVersion } from "../../../models/fleet/board/reviewMarks";

// The other half of the review: what this conversation wrote that's already in your own history, and which commits hold
// it. The review only lists what still differs from main, so committing an agent's work retires its rows, leaving the
// reader nowhere to find it; this hands back the same AgentReviewFile rows under a filter, so every review mechanism
// works on them for free.

// One commit as the panel's summary renders it: its own fields plus which repo and how much of this conversation's work
// it carries.
export interface AgentHistoryEntry extends AgentHistoryCommit {
    readonly repo: string;
}

// Named apart from the composable, so the background loader and the panel warm the same cache entry.
export const agentHistoryQuery = (agentId: MaybeRefOrGetter<string>, at?: MaybeRefOrGetter<string | undefined>) =>
    rpcQuery(`agents.history`, () => ({ id: toValue(agentId) }), { at });

export function useAgentHistory(agentId: Ref<string>, enabled: Ref<boolean>, at?: Ref<string | undefined>) {
    const reach = computed(() => at?.value);
    // Stale whenever the review is: agentReviewKeys invalidates the two together.
    const { query, error, loaded } = useSandboxQuery(
        {
            ...agentHistoryQuery(agentId, reach),
            enabled: computed(() => agentId.value !== `` && enabled.value),
        },
        reach,
    );

    const repos = computed(() => query.data.value?.repos ?? []);

    const commits = computed<readonly AgentHistoryEntry[]>(() =>
        repos.value.flatMap((group) => group.commits.map((commit) => ({ ...commit, repo: group.repo }))),
    );

    // Keyed exactly as the review's rows are (repo + path as JSON), so the viewed pass and selection address a file the
    // same way from either list.
    const files = computed<readonly AgentReviewFile[]>(() =>
        repos.value.flatMap((group) =>
            group.commits.flatMap((commit) =>
                commit.changes.map((change) => ({
                    repo: group.repo,
                    change: { ...change, landed: true },
                    key: JSON.stringify([group.repo, change.path]),
                    label: group.repo === `root` ? change.path : `${group.repo}/${change.path}`,
                    version: reviewFileVersion(change),
                    // A committed file can't be blocking a land: a land is refused over the working tree, and this one
                    // is no longer in it.
                    blocked: undefined,
                    carriedBy: { sha: commit.sha, short: commit.short, repo: group.repo },
                })),
            ),
        ),
    );

    // The same seam the review's grouping reads through, but its own: a repo the user has fully committed has no entry
    // in the review to name its packages.
    const modulesByRepo = computed<ReadonlyMap<string, readonly WorkspaceModule[]>>(
        () => new Map(repos.value.map((group) => [group.repo, group.modules])),
    );

    return {
        files,
        commits,
        count: computed(() => files.value.length),
        modulesOf: (repo: string): readonly WorkspaceModule[] => modulesByRepo.value.get(repo) ?? [],
        // Absorbed files no commit in the span accounts for, surfaced rather than swallowed: content can reach main by
        // roads other than a commit since the land.
        unaccounted: computed(() => query.data.value?.unaccounted ?? 0),
        fetching: query.isFetching,
        // What the panel has of the walk. Its wait reads this, not `fetching`: a later refresh over an answer already
        // drawn is not another wait, and drawing one would take the reader's place away.
        loaded,
        error,
    };
}
