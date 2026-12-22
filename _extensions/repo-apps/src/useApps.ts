import type { RepoApp, TemplateSummary } from "@intentic/sandbox-contract/schemas/workspace/workspace-repos";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, type Ref } from "vue";
import { host } from "./host";

// What Add app needs of one monorepo through the daemon's per-repo procedures: the apps already there (so a new one is not
// named after one of them) and the kinds templates.json can scaffold, and the add itself. Starting, stopping and previewing
// an app is the core Apps view's. Unpolled: the daemon announces a change to the list on the same `panels` domain as the
// preview list. Read only where `enabled` (a monorepo, the one kind of repository apps are added to).

export function useApps(repo: Ref<string>, enabled: MaybeRefOrGetter<boolean>) {
    const api = host();
    const queryClient = useQueryClient();
    const appsKey = computed(() => api.sandbox.readKey(`workspace.appsList`, { repo: repo.value }));

    const { query, error } = api.sandbox.query({
        queryKey: appsKey,
        queryFn: () => api.sandbox.rpc.workspace.appsList({ repo: repo.value }),
        enabled,
    });
    const { query: templatesQuery } = api.sandbox.query({
        queryKey: api.sandbox.readKey(`workspace.templates`),
        queryFn: () => api.sandbox.rpc.workspace.templates(),
        enabled,
    });

    const addApps = async (apps: { template: string; name: string }[]): Promise<void> => {
        await api.sandbox.rpc.workspace.addApps({ repo: repo.value, apps });
    };

    return {
        apps: computed<RepoApp[]>(() => query.data.value?.apps ?? []),
        templates: computed<TemplateSummary[]>(() => templatesQuery.data.value?.templates ?? []),
        error: computed(() => error.value ?? null),
        addApps,
        refresh: async (): Promise<void> => queryClient.invalidateQueries({ queryKey: appsKey.value }),
    };
}
