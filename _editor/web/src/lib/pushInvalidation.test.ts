import { type QueryKey, QueryClient, QueryObserver } from "@tanstack/vue-query";
import { invalidatePushedQueries } from "./pushInvalidation";
import { receiveDesktopShown } from "../workbench/window/onScreen";

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

let client: QueryClient;
const stops: (() => void)[] = [];
beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, refetchOnWindowFocus: false } } });
});
afterEach(() => {
    receiveDesktopShown(true);
    stops.splice(0).forEach((stop) => stop());
    client.clear();
});

// A query on screen whose every read waits to be answered: `reads` holds each one's answer.
const onScreen = (queryKey: QueryKey, cached?: string) => {
    if (cached !== undefined) {
        client.setQueryData(queryKey, cached);
    }
    const reads: ((value: string) => void)[] = [];
    stops.push(
        new QueryObserver(client, { queryKey, queryFn: () => new Promise<string>((resolve) => reads.push(resolve)) }).subscribe(() => undefined),
    );
    // Answers the read under way, and says what is on screen and how many reads there have been.
    const land = async (value: string): Promise<[string | undefined, number]> => {
        reads.at(-1)!(value);
        await tick();
        return [client.getQueryData<string>(queryKey), reads.length];
    };
    return { reads, land };
};

test("a burst of pushes lets a slow read land and queues one catch-up, overlapping prefixes included", async () => {
    const { reads, land } = onScreen([`slow`, `sandbox`], `cached`);
    void invalidatePushedQueries(client);
    await tick();
    void invalidatePushedQueries(client, { queryKey: [`slow`] });
    void invalidatePushedQueries(client, { queryKey: [`slow`, `sandbox`], exact: true });
    await tick();
    expect(reads).toHaveLength(1);
    expect(await land(`first read`)).toEqual([`first read`, 2]);
    expect(await land(`caught up`)).toEqual([`caught up`, 2]);
});

test("a push joining a mounting read catches up after that snapshot lands", async () => {
    const { land } = onScreen([`mounting`]);
    void invalidatePushedQueries(client, { queryKey: [`mounting`] });
    expect(await land(`before push`)).toEqual([`before push`, 2]);
    expect(await land(`after push`)).toEqual([`after push`, 2]);
});

test("a slow sibling in a broad invalidation cannot hold back another query's catch-up", async () => {
    const { land } = onScreen([`siblings`, `first`], `cached`);
    const slow = onScreen([`siblings`, `slow`], `cached`);
    void invalidatePushedQueries(client, { queryKey: [`siblings`] });
    await tick();
    void invalidatePushedQueries(client, { queryKey: [`siblings`, `first`] });
    await tick();
    expect(await land(`first`)).toEqual([`first`, 2]);
    expect(await land(`caught up`)).toEqual([`caught up`, 2]);
    expect(slow.reads).toHaveLength(1);
});

test("a push during a prefetch leaves its landed snapshot stale, read again by nobody", async () => {
    const answer = Promise.withResolvers<string>();
    const queryFn = jest.fn(() => answer.promise);
    const reading = client.fetchQuery({ queryKey: [`prefetch`], queryFn });
    void invalidatePushedQueries(client, { queryKey: [`prefetch`] });
    answer.resolve(`before push`);
    await reading;
    await tick();
    expect([client.getQueryState([`prefetch`])?.isInvalidated, queryFn.mock.calls.length]).toEqual([true, 1]);
});

/* Every push cost every open window a read, hidden ones included. Out of sight a push marks what it names stale; the
   window reads back what is on screen once it is seen again, a read that opted out of refetch-on-focus included. */
test("a push heard out of sight costs no read until the window is seen again, and then only what is on screen", async () => {
    const { reads, land } = onScreen([`hidden`, `shown`], `cached`);
    const unobserved = jest.fn(async () => `fresh`);
    client.setQueryData([`hidden`, `left`], `cached`);
    client.getQueryCache().build(client, { queryKey: [`hidden`, `left`], queryFn: unobserved });
    receiveDesktopShown(false);
    void invalidatePushedQueries(client, { queryKey: [`hidden`] });
    void invalidatePushedQueries(client, { queryKey: [`hidden`] });
    await tick();
    expect([reads.length, client.getQueryState([`hidden`, `shown`])?.isInvalidated]).toEqual([0, true]);
    receiveDesktopShown(true);
    await tick();
    expect(await land(`fresh`)).toEqual([`fresh`, 1]);
    expect([unobserved.mock.calls.length, client.getQueryState([`hidden`, `left`])?.isInvalidated]).toEqual([0, true]);
});
