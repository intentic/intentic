import { computed, watch } from "vue";
import { invalidatePushedQueries } from "../../lib/pushInvalidation";
import { workingReviewKeys, rpcPrefix } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { throttleTrailing } from "../../lib/throttleTrailing";
import { useChat } from "../conversations/run/useChat";
import { landingNow } from "./landing";

// Throttled: several agents ending turns at once would otherwise trigger a rescan each, collapsed into one.
// Same window as the file-watcher's own refresh (systemEvents).
const TURN_END_REFRESH_MS = 1000;

let started = false;

/**
 * Rereads the review and timeline when any turn ends, across every conversation, not just the active tab's. Started at
 * module scope by useChanges.ts, not inside useChanges(), since a watch there dies when the shell component unmounts.
 */
export const rereadAsTurnsEnd = (): void => {
    if (started) {
        return;
    }
    started = true;
    const { conversations } = useChat();
    // Each turn by its run, not how many there are: one ending as another starts, a queued message's own included, leaves
    // the count where it was, and the review went on showing what stood before it.
    const turnsRunning = computed(() => conversations.value.flatMap((conversation) => conversation.turn.liveRun.value ?? []));
    const refreshReviewable = throttleTrailing(() => {
        // The timeline is cheap and a land's own commits belong on it; the review is neither, so it waits (useChanges.ts
        // gates its read on the same flag).
        if (!landingNow.value) {
            for (const queryKey of workingReviewKeys) {
                void invalidatePushedQueries(queryClient, { queryKey });
            }
        }
        void invalidatePushedQueries(queryClient, { queryKey: rpcPrefix(`history.list`) });
    }, TURN_END_REFRESH_MS);
    watch(turnsRunning, (now, was) => {
        if (was.some((run) => !now.includes(run))) {
            refreshReviewable();
        }
    });
};
