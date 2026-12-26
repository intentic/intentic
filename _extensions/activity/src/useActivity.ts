import type { ActivityEvent, ActivityStatus } from "@intentic/sandbox-contract/schemas/activity";
import { useLoaded } from "@intentic/extension-api";
import { useInfiniteQuery } from "@tanstack/vue-query";
import { computed, type Ref, watch } from "vue";
import { sinceOf, type TimeWindow } from "@intentic/extension-ui";
import { host } from "./host";

// The activity feed: the daemon's durable event log (wakes, outbound calls, turn lifecycle, failures) plus live
// connection/voice status. Paged, since a fixed limit would silently lie: the window decides how far back to pull.
// Bounded at MAX_PAGES; `truncated` says when that bound bit.
// Never polled: the `activity` push and the manifest's config-file bindings are both reads' only feed.

// Contract's per-request ceiling (ActivityQuerySchema); fewer, bigger pages beat many small round trips.
const PAGE = 500;
// 4×500 = 2,000, matching the daemon's prune ceiling (activity-store.ts KEEP_LINES); only bites past that.
const MAX_PAGES = 4;

export function useActivity(window: Ref<TimeWindow>) {
    const api = host();
    // A paged read keeps pages rather than the procedure's answer, so it stays on vue-query's own `useInfiniteQuery`, gated
    // on the sandbox answering by hand; `api.sandbox.query` is for the reads that hold one answer.
    const enabled = computed(() => api.sandbox.reachable());

    const feed = useInfiniteQuery({
        queryKey: api.sandbox.key(`activity`),
        queryFn: async ({ pageParam }) => (await api.sandbox.rpc.activity.list({ limit: PAGE, before: pageParam })).events,
        initialPageParam: undefined as number | undefined,
        // The oldest event's `at` is the next exclusive cursor; a short page is the end of the log.
        getNextPageParam: (last: ActivityEvent[]) => (last.length < PAGE ? undefined : last.at(-1)?.at),
        enabled,
    });
    // Keyed by its procedure, which the `activity` push and the config-file bindings reach through the host's table of
    // pushed reads; the feed above stays on a name of its own, since an infinite query holds pages rather than the
    // procedure's answer.
    const { query: status, error: statusError } = api.sandbox.query({
        queryKey: api.sandbox.readKey(`activity.status`),
        queryFn: () => api.sandbox.rpc.activity.status(),
    });

    const events = computed<ActivityEvent[]>(() => (feed.data.value?.pages ?? []).flat());
    // The feed as the timeline draws it: wanted whenever it is shown, so a feed held while the sandbox wakes is a wait.
    const loaded = useLoaded(() => ({
        data: feed.data.value === undefined ? undefined : events.value,
        error: feed.error.value?.message,
        fetching: feed.isFetching.value,
        wanted: true,
        retry: () => {
            void feed.refetch();
            void status.refetch();
        },
    }));
    const pages = computed(() => feed.data.value?.pages.length ?? 0);
    // Whether history reaches the window's edge; false drives the pull below and, if capped, `truncated`.
    const covered = computed(() => {
        if (window.value === `all`) {
            return feed.hasNextPage.value !== true;
        }
        const oldest = events.value.at(-1);
        return oldest === undefined || oldest.at <= sinceOf(window.value, Date.now()) || feed.hasNextPage.value !== true;
    });

    // Widens by pulling one page per pass; narrowing is free since pages stay cached. Re-entrant: fetchNextPage no-ops
    // mid-flight. A page that failed stops the pull until the feed is read again: its own settling would otherwise start the
    // next try at once, for as long as the sandbox kept refusing.
    watch(
        [covered, pages, () => feed.isFetching.value],
        () => {
            if (!covered.value && pages.value < MAX_PAGES && !feed.isFetching.value && !feed.isFetchNextPageError.value) {
                void feed.fetchNextPage();
            }
        },
        { immediate: true },
    );

    return {
        events,
        status: computed<ActivityStatus | undefined>(() => status.data.value),
        // A feed that failed with nothing to show says so in the timeline (`loaded`), once for both reads: the status beside
        // it fails for the same reason, and its words over the timeline's were the same words twice.
        error: computed(() => (loaded.value.state === `failed` ? undefined : (feed.error.value?.message ?? statusError.value))),
        loaded,
        // True when the window needs more than the page bound allows; the feed is a prefix, and says so.
        truncated: computed(() => !covered.value && pages.value >= MAX_PAGES),
    };
}
