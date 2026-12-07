import { type InfiniteData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { host } from "../host";
import { type FeedOrder, type FeedPage, type FeedScope, type Item, routes } from "../wire";

/* THE FEED'S READS: pages of envelopes for one order, scope and search, read as the reader scrolls; a quiet look at the
   first page every minute, which only counts what is new (the list never moves under the reader); one envelope whole,
   with its original, when its panel opens; and a check run again on a press. */

export interface FeedSelection {
    readonly order: FeedOrder;
    readonly scope: FeedScope;
    readonly q: string;
}

const PAGE = 30;
const HEAD_MS = 60_000;
// While sources are being read and nothing has landed yet, the list fills in as items arrive.
const FILLING_MS = 3_000;

const pathOf = (selection: FeedSelection, cursor?: string, limit = PAGE): string => {
    const params = new URLSearchParams({ order: selection.order, scope: selection.scope, limit: String(limit) });
    if (selection.q.trim() !== ``) {
        params.set(`q`, selection.q.trim());
    }
    if (cursor !== undefined) {
        params.set(`cursor`, cursor);
    }
    return `${routes.feed}?${params}`;
};

const feedKey = () => host().sandbox.key(`network`, `feed`);
const itemKey = (id: string) => host().sandbox.key(`network`, `item`, id);

export const useFeed = (selection: MaybeRefOrGetter<FeedSelection>, filling: MaybeRefOrGetter<boolean>) => {
    const client = useQueryClient();
    const key = computed(() => [...feedKey(), toValue(selection)] as const);
    const pages = useInfiniteQuery({
        queryKey: key,
        queryFn: ({ pageParam }: { pageParam: string | undefined }) => host().backend.json<FeedPage>(pathOf(toValue(selection), pageParam)),
        // SAFETY: widens the literal `undefined` to the cursor type the next pages carry; the first page has none.
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last: FeedPage) => last.next ?? undefined,
        // allow(product-polling): only while a read is in flight and less than a page shows, so the first open fills in as sources land;
        // the backend has no push to its views.
        refetchInterval: (query) => (toValue(filling) && (query.state.data?.pages[0]?.items.length ?? 0) < PAGE ? FILLING_MS : false),
    });
    // Pages read at different moments can overlap (an item re-ranked between two reads): each envelope shows once.
    const items = computed<Item[]>(() => {
        const seen = new Set<string>();
        return (pages.data.value?.pages ?? []).flatMap((page) => page.items).filter((item) => {
            if (seen.has(item.id)) {
                return false;
            }
            seen.add(item.id);
            return true;
        });
    });
    // The first page as it stands now, for counting what is new above the reader without moving the list.
    const head = useQuery({
        queryKey: computed(() => [...key.value, `head`] as const),
        queryFn: () => host().backend.json<FeedPage>(pathOf(toValue(selection))),
        // allow(product-polling): counts what is new above the reader; new items arrive from reads, deliveries and the curator,
        // none of which the backend can push to a view. Paused while hidden, stopped unmounted.
        refetchInterval: HEAD_MS,
        enabled: computed(() => items.value.length > 0),
    });
    const fresh = computed(() => {
        const shown = new Set(items.value.map((item) => item.id));
        return (head.data.value?.items ?? []).filter((item) => !shown.has(item.id)).length;
    });
    // Take what is new: the list starts again from its first page.
    const showFresh = async (): Promise<void> => {
        await client.resetQueries({ queryKey: key.value, exact: true });
    };
    // A changed envelope (a check run again) replaces itself wherever a page holds it.
    const replace = (next: Item): void => {
        client.setQueriesData<InfiniteData<FeedPage>>({ queryKey: feedKey() }, (data) =>
            data === undefined || !(`pages` in data) ? data : { ...data, pages: data.pages.map((page) => ({ ...page, items: page.items.map((item) => (item.id === next.id ? { ...next, original: undefined } : item)) })) },
        );
        client.setQueryData(itemKey(next.id), next);
    };
    return { pages, items, fresh, showFresh, replace };
};

// One envelope whole, with the source's original payload, read when its panel opens.
export const useEnvelope = (id: MaybeRefOrGetter<string | undefined>) =>
    useQuery({
        queryKey: computed(() => itemKey(toValue(id) ?? ``)),
        queryFn: () => host().backend.json<Item>(`${routes.items}/${encodeURIComponent(toValue(id) ?? ``)}`),
        enabled: computed(() => toValue(id) !== undefined),
    });

export const useVerify = (onDone: (item: Item) => void) =>
    useMutation({
        mutationFn: (id: string) =>
            host().backend.json<Item>(`${routes.items}/${encodeURIComponent(id)}/verify`, { method: `POST`, headers: { "content-type": `application/json` }, body: `{}` }),
        onSuccess: onDone,
    });
