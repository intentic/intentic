import { MERGED_WORK_MAX, MERGED_WORK_PAGE } from "@intentic/sandbox-contract/schemas/git/merged-work";
import { computed, ref } from "vue";
import { projectScope, withinScope } from "../../../app/projectScope";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { keepWithinSandbox } from "../../../lib/queryKeys";
import { mergedTimeline } from "./mergedTimeline";

// What was merged lately, read off every repository's main line and drawn by the History panel. The daemon answers the
// newest commits whole; reaching further back asks for more of them rather than for a page, so a merge that lands
// meanwhile never shifts a page's edge. Read again whenever the refs move (systemEvents.ts `refsChanged`).

const PART = `merged`;

export const useMergedWork = () => {
    const limit = ref(MERGED_WORK_PAGE);
    const read = rpcQuery(`git.merged`, () => ({ limit: limit.value }));
    const { query, loaded } = useSandboxQuery({ ...read, placeholderData: keepWithinSandbox(read.queryKey, () => PART) });

    // The open project's repositories only (app/projectScope.ts), like every other repository-keyed list; the workspace's
    // own repository is outside every project.
    const days = computed(() =>
        mergedTimeline(query.data.value?.commits ?? [], (repo) => projectScope.value === undefined || (repo !== `root` && withinScope(repo))),
    );

    return {
        days,
        loaded,
        refetch: query.refetch,
        fetching: query.isFetching,
        hasMore: computed(() => query.data.value?.hasMore === true && limit.value < MERGED_WORK_MAX),
        /** Reaching back, as against reading the same span again. */
        reaching: computed(() => query.isPlaceholderData.value),
        showOlder: (): void => {
            limit.value = Math.min(limit.value * 2, MERGED_WORK_MAX);
        },
    };
};
