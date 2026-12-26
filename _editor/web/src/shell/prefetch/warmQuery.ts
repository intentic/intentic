import { type MaybeRefOrGetter, toValue } from "vue";
import type { QueryFunction } from "@tanstack/vue-query";
import { queryClient } from "../../lib/queryPersistence";
import type { WarmBand, WarmTask } from "./warmPlan";
import { accessReasonOf } from "../../client/sandbox/access/accessReason";

// Turns a cached read into a wish: every task reads through the same query the screen uses, so a warmed
// answer and a clicked one are one cache entry (fetchQuery dedupes per key). A wish is declared as a
// query, not a callback, so the key it's satisfied by is necessarily the key its fetch writes.

// In hand only if data is present and not invalidated; invalidated data must count as missing, or the
// loader would go quiet exactly when the screen behind it goes stale. A read the person's access refuses is in hand
// too: there is nothing to warm, and asking again would only be refused again (client/sandbox/access/).
// Data its query calls `static` is held whatever was invalidated: its key names the version of the thing it is.
export const heldInCache = (queryKey: readonly unknown[], staleTime?: WarmSpec[`staleTime`]): boolean => {
    const state = queryClient.getQueryState([...queryKey]);
    return (state?.data !== undefined && (staleTime === `static` || !state.isInvalidated)) || accessReasonOf(state?.error) !== undefined;
};

// One cached read, as the query that defines it. Caching terms (staleTime, gcTime) are optional and
// belong to the owning surface; a wish carries whatever it already decided.
export interface WarmSpec {
    // A plain key, or the computed one an rpcQuery builds, read when the task runs.
    readonly queryKey: MaybeRefOrGetter<readonly unknown[]>;
    readonly queryFn: QueryFunction<unknown>;
    readonly staleTime?: number | `static`;
    readonly gcTime?: number;
}

/** A wish for one cached read: fetch it into its own key, and consider it satisfied when that key holds data. */
export const warmQuery = (key: string, band: WarmBand, query: WarmSpec): WarmTask => ({
    key,
    band,
    have: () => heldInCache(toValue(query.queryKey), query.staleTime),
    cached: () => queryClient.getQueryState([...toValue(query.queryKey)]) !== undefined,
    // No retry: a failed warm leaves nothing cached, so the next click retries for real and can surface the error. A
    // refusal of the person's access is the wish answered, not a failure the loader should pause for.
    read: () =>
        queryClient.fetchQuery({ ...query, queryKey: [...toValue(query.queryKey)], retry: false }).catch((error: Error) => {
            if (accessReasonOf(error) === undefined) {
                throw error;
            }
        }),
});
