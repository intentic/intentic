// A cache write the browser refuses (a full or disabled IndexedDB) is dropped, never an unhandled rejection.
import type { PersistedClient } from "@tanstack/query-persist-client-core";
import { dehydrate, QueryClient } from "@tanstack/vue-query";
import { advanceTimersByTimeAsync, freshImport, waitFor } from "@intentic/testing/bun";
import { buildId } from "../../app/buildEpoch";
import { rpcKeyAt } from "../queryKeys";

// Typed as idb-keyval's own `set`, so a test reads back the client it was handed.
const set = jest.fn(async (_key: IDBValidKey, _client: PersistedClient): Promise<void> => {
    throw new DOMException(`The quota has been exceeded.`, `QuotaExceededError`);
});
// What the disk holds: nothing, unless a case says otherwise.
const get = jest.fn(async (_key: IDBValidKey): Promise<PersistedClient | undefined> => undefined);
jest.doMock(`idb-keyval`, () => ({ get, set, del: async () => undefined, keys: async () => [] }));

const { queryClient, restorePersistedQueries } = await import(`../queryPersistence`);

// The runtime's own hook for a rejection nobody handled; the web tsconfig types `process` without it.
const runtime = process as unknown as {
    on: (event: `unhandledRejection`, listener: (reason: unknown) => void) => void;
    off: (event: `unhandledRejection`, listener: (reason: unknown) => void) => void;
};

it(`drops a cache write the browser refuses instead of rejecting unhandled`, async () => {
    const unhandled: unknown[] = [];
    const record = (reason: unknown): void => {
        unhandled.push(reason);
    };
    runtime.on(`unhandledRejection`, record);
    try {
        await restorePersistedQueries(`user_1`);
        queryClient.setQueryData([`settings`], { theme: `dark` });
        // A hang bound, not a latency: the snapshot is taken when the 2s persist window closes (queryPersistence.ts).
        await waitFor(() => expect(set).toHaveBeenCalledTimes(1), { timeout: 5000 });
        // One macrotask for the rejection to surface, were it unhandled.
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(unhandled).toEqual([]);
    } finally {
        runtime.off(`unhandledRejection`, record);
    }
});

describe(`how often the mirror is written`, () => {
    // Each case its own copy, its write interval unopened: the module installs its persister once per page.
    const load = (): Promise<typeof import("../queryPersistence")> => freshImport(`../queryPersistence`, import.meta.url);
    // The mirror's write interval (MIRROR_EVERY_MS) and the settle before a snapshot (PERSIST_WINDOW_MS).
    const INTERVAL_MS = 15_000;
    const SETTLE_MS = 2_000;

    beforeEach(() => {
        set.mockReset();
        set.mockResolvedValue(undefined);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it(`keeps shared links and their fragment keys out of IndexedDB`, async () => {
        const { queryClient: cache, restorePersistedQueries: restore } = await load();
        await restore(`user_1`);
        jest.useFakeTimers();
        cache.setQueryData(rpcKeyAt(`here`, `shareLinks.list`), { links: [{ url: `https://share.test/s/example#private-key` }] });
        cache.setQueryData([`settings`], { theme: `dark` });
        await advanceTimersByTimeAsync(SETTLE_MS + 500);
        const saved = set.mock.calls[0]?.[1];
        expect(saved?.clientState.queries.map((query) => query.queryKey)).toEqual([[`settings`]]);
    });

    it(`keeps one write in flight, and writes only the newest cache after it once the interval is up`, async () => {
        const { queryClient: cache, restorePersistedQueries: restore } = await load();
        await restore(`user_1`);
        let finishFirst: (() => void) | undefined;
        set.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    finishFirst = resolve;
                }),
        );
        jest.useFakeTimers();
        cache.setQueryData([`coalesce`, 1], `first`);
        // The first change after a quiet spell is written as soon as it settles.
        await advanceTimersByTimeAsync(SETTLE_MS + 500);
        expect(set).toHaveBeenCalledTimes(1);
        cache.setQueryData([`coalesce`, 2], `middle`);
        cache.setQueryData([`coalesce`, 3], `latest`);
        await advanceTimersByTimeAsync(SETTLE_MS + 500);
        expect(set).toHaveBeenCalledTimes(1);
        finishFirst?.();
        await advanceTimersByTimeAsync(INTERVAL_MS);
        expect(set).toHaveBeenCalledTimes(2);
        const saved = set.mock.calls[1]?.[1];
        expect(saved?.clientState.queries.map((query) => query.queryKey)).toContainEqual([`coalesce`, 3]);
    });

    it(`writes a cache that keeps changing at most once an interval`, async () => {
        const { queryClient: cache, restorePersistedQueries: restore } = await load();
        await restore(`user_1`);
        jest.useFakeTimers();
        for (let second = 0; second < 20; second += 1) {
            cache.setQueryData([`busy`], second);
            await advanceTimersByTimeAsync(1_000);
        }
        // At ~2s the first, at the interval's end (~17s) the newest since.
        expect(set).toHaveBeenCalledTimes(2);
        await advanceTimersByTimeAsync(INTERVAL_MS);
        expect(set).toHaveBeenCalledTimes(3);
        expect(set.mock.calls[2]?.[1].clientState.queries.map((query) => query.state.data)).toEqual([19]);
    });

    it(`writes nothing when every mirrored query still holds what was last written`, async () => {
        const { queryClient: cache, restorePersistedQueries: restore } = await load();
        await restore(`user_1`);
        jest.useFakeTimers();
        const roster = { members: [`ada`, `grace`] };
        cache.setQueryData([`roster`], roster);
        await advanceTimersByTimeAsync(SETTLE_MS + 500);
        expect(set).toHaveBeenCalledTimes(1);
        // A reconnect distrusts everything, and a refetch that answers the same keeps the very object (structural
        // sharing): the cache changed, what the disk would hold did not.
        await cache.invalidateQueries();
        cache.setQueryData([`roster`], roster);
        await advanceTimersByTimeAsync(INTERVAL_MS + SETTLE_MS + 500);
        expect(set).toHaveBeenCalledTimes(1);
        cache.setQueryData([`roster`], { members: [`ada`, `grace`, `linus`] });
        await advanceTimersByTimeAsync(SETTLE_MS + 500);
        expect(set).toHaveBeenCalledTimes(2);
    });
});

// The guard waits on this read before any route mounts, so it must not be able to hold the first screen for good.
describe(`the read the first screen waits on`, () => {
    const load = (): Promise<typeof import("../queryPersistence")> => freshImport(`../queryPersistence`, import.meta.url);
    // RESTORE_BUDGET_MS in queryPersistence.ts.
    const BUDGET_MS = 3_000;
    const kept = (data: unknown): PersistedClient => {
        const source = new QueryClient();
        source.setQueryData([`settings`], data);
        return { timestamp: Date.now(), buster: `user_1:${buildId()}`, clientState: dehydrate(source) };
    };

    afterEach(() => {
        get.mockReset();
        get.mockResolvedValue(undefined);
        jest.useRealTimers();
    });

    it(`paints what the disk held when it answers in time`, async () => {
        get.mockResolvedValueOnce(kept({ theme: `dark` }));
        const { queryClient: cache, restorePersistedQueries: restore } = await load();
        await restore(`user_1`);
        expect(cache.getQueryData([`settings`])).toEqual({ theme: `dark` });
    });

    it(`restores nothing once the budget is spent, and a read that lands after it never hydrates`, async () => {
        let answer: (client: PersistedClient) => void = () => undefined;
        get.mockImplementationOnce(
            () =>
                new Promise<PersistedClient>((resolve) => {
                    answer = resolve;
                }),
        );
        const { queryClient: cache, restorePersistedQueries: restore } = await load();
        jest.useFakeTimers();
        let restored = false;
        const restoring = restore(`user_1`).then(() => {
            restored = true;
        });
        await advanceTimersByTimeAsync(BUDGET_MS - 1);
        expect(restored).toBe(false);
        await advanceTimersByTimeAsync(1);
        await restoring;
        answer(kept({ theme: `dark` }));
        await advanceTimersByTimeAsync(0);
        expect(cache.getQueryData([`settings`])).toBeUndefined();
    });
});
