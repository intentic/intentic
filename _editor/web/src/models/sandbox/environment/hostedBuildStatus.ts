import type { HostedBuildStatus } from "@intentic/api-contract";
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";
import { apiClient } from "../../../lib/useApi";
import { hostedBuildKey } from "./hostedBuildKey";

// Where the platform's build of a hosted sandbox's environment stands, and the recipe its machine last started on. One
// query for every reader (features/sandbox/secrets/useHostedBuild.ts, which also starts one, and useOneSwap.ts). Polls
// only while a build is in flight; keyed under `sandbox` so the persisted cache never retains a build log.
const POLL_MS = 5_000;

export function useHostedBuildStatus(sandboxId: () => string | undefined, api: Pick<typeof apiClient.sandbox, `hostedBuildStatus`> = apiClient.sandbox) {
    const query = useQuery({
        queryKey: computed(() => hostedBuildKey(sandboxId() ?? ``)),
        queryFn: async (): Promise<HostedBuildStatus> => api.hostedBuildStatus({ sandboxId: sandboxId() ?? `` }),
        enabled: computed(() => sandboxId() !== undefined),
        // allow(product-polling): a hosted build runs on the platform, which pushes nothing to a page; only while it builds
        refetchInterval: (current) => (current.state.data?.build?.state === `building` ? POLL_MS : false),
    });
    const build = computed(() => query.data.value?.build ?? undefined);
    const applied = computed(() => query.data.value?.applied ?? undefined);
    return { query, build, applied };
}
