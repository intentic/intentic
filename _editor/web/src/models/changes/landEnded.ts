import { nextTick, shallowRef, watch } from "vue";
import { invalidatePushedQueries } from "../../lib/pushInvalidation";
import { agentReviewPrefixes, rpcPrefix, workingReviewKeys } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { landingAgents, type LandingAgent } from "./landing";

/**
 * The last land to end, and what it carried. The roster drops `landing` once the patch is in the tree, but the review
 * still holds its answer from before the land until the rescan that drop releases comes back, so a view goes on saying
 * the land until it has answered past this moment (useChanges `arriving`). Otherwise a clean tree's "No uncommitted
 * changes." flashes between the arriving chip and the landed files.
 */
export const landEnded = shallowRef<{ readonly at: number; readonly agents: readonly LandingAgent[] } | undefined>(undefined);

/**
 * The Changes list first, every agent's review once the list has answered. All of them run git in the same repos, and
 * the reviews (a few git processes per repo per agent) used to queue in front of the one read the person is waiting on:
 * the editor's slow reports for that read had a p50 near 2 s and a p90 of 4–7.5 s after a land (2026-12). A list
 * re-enabled by the land's end starts its read in the same flush, hence the tick before looking for reads under way.
 */
export const refreshAfterLand = async (): Promise<void> => {
    await Promise.allSettled(workingReviewKeys.map((queryKey) => invalidatePushedQueries(queryClient, { queryKey })));
    await nextTick();
    const cache = queryClient.getQueryCache();
    const lists = [rpcPrefix(`git.changes`), rpcPrefix(`git.viewChanges`)].flatMap((queryKey) => cache.findAll({ queryKey, fetchStatus: `fetching` }));
    await Promise.allSettled(lists.map((query) => query.promise));
    await Promise.allSettled(agentReviewPrefixes.map((queryKey) => invalidatePushedQueries(queryClient, { queryKey })));
};

// A land applying to the tree is the one moment a rescan is both wrong and expensive: the patch is half in, and the
// scan it would run fights the land for git subprocesses. Both refresh paths park on `landingNow`, and this is what
// ends the pause — for a land nobody in this browser asked for as much as for one somebody pressed.
watch(landingAgents, (now, was) => {
    if (was.length > 0 && now.length === 0) {
        landEnded.value = { at: Date.now(), agents: was };
        void refreshAfterLand();
    }
});
