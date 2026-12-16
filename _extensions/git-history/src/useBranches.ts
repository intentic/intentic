import type { GitBranch, GitRemoteBranch } from "@intentic/sandbox-contract/schemas/git/git";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, type Ref } from "vue";
import { host } from "./host.js";
import { t } from "./i18n.js";
import { useAsyncAction } from "./useAsyncAction.js";
import { groupBranches } from "./groupBranches.js";
import { useRefRefresh } from "./useRefRefresh.js";

// One repo's branches for the header's branch list; re-keys when `repo` changes. Every write refreshes both the branch
// list and the log, since both render ref decorations. Nothing here switches the shared checkout: it stays on its main
// line, and another branch is viewed in the Workspace or started from (branchActions.ts).

export function useBranches(repo: Ref<string>) {
    const api = host();
    const queryClient = useQueryClient();

    const branchesKey = computed(() => api.sandbox.readKey(`git.branches`, { repo: repo.value }));
    const { query, error } = api.sandbox.query({
        queryKey: branchesKey,
        queryFn: () => api.sandbox.rpc.git.branches({ repo: repo.value }),
    });
    // Ahead/behind and the checked-out branch move with refs, mostly the agent's doing rather than this switcher's.
    useRefRefresh(repo, [branchesKey]);

    const branches = computed<readonly GitBranch[]>(() => query.data.value?.branches ?? []);
    const remotes = computed<readonly GitRemoteBranch[]>(() => query.data.value?.remotes ?? []);
    // `main` and `origin/main` render as one row instead of two peers to tell apart by a prefix.
    const groups = computed(() => groupBranches(branches.value, remotes.value));
    const current = computed(() => branches.value.find((branch) => branch.current));

    const { busy, error: actionError, run } = useAsyncAction();

    // Invalidates the branch list and the graph's ref decorations, two disjoint caches with no ordering between them.
    const invalidateRefs = (): Promise<unknown> =>
        Promise.all([
            queryClient.invalidateQueries({ queryKey: branchesKey.value }),
            queryClient.invalidateQueries({ queryKey: api.sandbox.key(`git-history`, `log`, repo.value) }),
        ]);

    // `start` defaults to HEAD daemon-side. Created, never switched to: the shared checkout refuses that.
    const create = (name: string, options: { start?: string } = {}): Promise<void> =>
        run(async () => {
            await api.sandbox.rpc.git.createBranchAt({ repo: repo.value, name, ...options });
            await invalidateRefs();
        }, t(`useBranches.couldntCreate`));

    // Pushing is not here: a push outlives the tab that pressed it, so its run and verdict are the module's (usePush.ts).

    // git refuses to delete a branch with commits nowhere else; `force` is the caller's deliberate retry after that
    // refusal.
    const remove = (name: string, force = false): Promise<void> =>
        run(
            async () => {
                await api.sandbox.rpc.git.deleteBranch({ repo: repo.value, name, force });
                await invalidateRefs();
            },
            force ? t(`useBranches.couldntDelete`) : t(`useBranches.unmerged`),
        );

    return {
        branches,
        remotes,
        groups,
        current,
        loading: query.isFetching,
        error,
        busy,
        actionError,
        refresh: (): Promise<unknown> => invalidateRefs(),
        create,
        remove,
    };
}
