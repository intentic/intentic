import { type MaybeRefOrGetter, toValue, watch } from "vue";
import type { ViewScope } from "../../app/workspaceScope";
import { invalidatePushedQueries } from "../../lib/pushInvalidation";
import { queryClient } from "../../lib/queryPersistence";
import { throttleTrailing } from "../../lib/throttleTrailing";
import { registry } from "../fleet/useAgents-registry";

// A conversation's own checkout lives outside /work, so no file push names its writes (the shared tree's do). Its agent's
// card moves on the roster as it works (`updatedAt`, pushed on /events), which is when the checkout's changes are read
// again, at most once a second; it used to be asked every ten seconds whether anything moved or not.
const CHECKOUT_REREAD_MS = 1000;

/** Reads `key` again whenever the agent whose checkout `view` shows moves on the roster; nothing for any other view. */
export const rereadCheckoutAsItsAgentWorks = (view: MaybeRefOrGetter<ViewScope>, key: () => readonly unknown[]): void => {
    const reread = throttleTrailing(() => void invalidatePushedQueries(queryClient, { queryKey: key() }), CHECKOUT_REREAD_MS);
    watch(
        () => {
            const agent = toValue(view).agent;
            return agent === undefined ? undefined : registry.value.find((card) => card.id === agent)?.updatedAt;
        },
        (moved, before) => {
            if (moved !== undefined && before !== undefined && moved !== before) {
                reread();
            }
        },
    );
};
