import { nextTick, shallowRef, watch } from "vue";
import { invalidatePushedQueries } from "../../lib/pushInvalidation";
import { agentReviewPrefixes, rpcPrefix, workingReviewKeys } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { landingAgents, type LandingAgent } from "./landing";

/** A session whose land has ended, and the moment from which a read of the tree shows what it carried. */
interface EndedLand {
    readonly agent: LandingAgent;
    readonly at: number;
}
// Its work is in the tree while another session's is still going in: no read is asked until that one ends too.
const UNREAD = Infinity;

/**
 * The lands that have ended, each session's last. The roster drops `landing` once the patch is in the tree, but the
 * review still holds its answer from before the land until the rescan that drop releases comes back, so a view goes on
 * saying the land until it has answered past this moment (useChanges `arriving`). Otherwise a clean tree's "No
 * uncommitted changes." flashes between the arriving chip and the landed files; and of two sessions landing together,
 * the first to end lost its chip, and a press waiting on it (scheduledChip.ts), until the second had ended as well.
 */
export const landsEnded = shallowRef<readonly EndedLand[]>([]);

const noteEnded = (now: readonly LandingAgent[], was: readonly LandingAgent[]): void => {
    const going = new Set(now.map((agent) => agent.id));
    const gone = was.filter((agent) => !going.has(agent.id));
    const again = new Set([...going, ...gone.map((agent) => agent.id)]);
    const ended = [...landsEnded.value.filter(({ agent }) => !again.has(agent.id)), ...gone.map((agent) => ({ agent, at: UNREAD }))];
    const at = Date.now();
    landsEnded.value = now.length > 0 ? ended : ended.map((land) => (land.at === UNREAD ? { ...land, at } : land));
};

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
    noteEnded(now, was);
    if (was.length > 0 && now.length === 0) {
        void refreshAfterLand();
    }
});
