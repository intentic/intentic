// jsdom because the roster store's import chain reaches the app's environment read at module eval.
import "@intentic/testing/dom";
import { QueryObserver } from "@tanstack/vue-query";
import { unref } from "vue";
import { rpcKey } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { refreshAfterLand } from "./landEnded";

// What a land's end reads, in order. The Changes list and every agent's review all run git in the same repos, and the
// reviews used to go out with the list and queue in front of it; the person is waiting on the list.

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
// A bare observer, unlike useQuery, does not unref the active sandbox the key ends with.
const keyOf = (...args: Parameters<typeof rpcKey>): unknown[] => rpcKey(...args).map((part) => unref(part));

afterEach(() => {
    queryClient.clear();
});

test("every agent's review is read again only once the Changes list has answered", async () => {
    const order: string[] = [];
    const listed = Promise.withResolvers<{ repos: [] }>();
    const changesKey = keyOf(`git.changes`);
    const reviewKey = keyOf(`agents.diff`, { id: `c1` });
    queryClient.setQueryData(changesKey, { repos: [] });
    queryClient.setQueryData(reviewKey, {});
    const list = new QueryObserver(queryClient, {
        queryKey: changesKey,
        queryFn: () => {
            order.push(`list`);
            return listed.promise;
        },
        staleTime: Infinity,
        retry: false,
    });
    const review = new QueryObserver(queryClient, {
        queryKey: reviewKey,
        queryFn: () => {
            order.push(`review`);
            return Promise.resolve({});
        },
        staleTime: Infinity,
        retry: false,
    });
    const unsubscribe = [list.subscribe(() => undefined), review.subscribe(() => undefined)];
    try {
        const refreshed = refreshAfterLand();
        for (let frame = 0; frame < 5; frame += 1) {
            await tick();
        }
        expect(order).toEqual([`list`]);
        listed.resolve({ repos: [] });
        await refreshed;
        expect(order).toEqual([`list`, `review`]);
    } finally {
        for (const stop of unsubscribe) {
            stop();
        }
    }
});

test("with no Changes list open, the reviews are read at once", async () => {
    const order: string[] = [];
    const reviewKey = keyOf(`agents.diff`, { id: `c1` });
    queryClient.setQueryData(reviewKey, {});
    const review = new QueryObserver(queryClient, {
        queryKey: reviewKey,
        queryFn: () => {
            order.push(`review`);
            return Promise.resolve({});
        },
        staleTime: Infinity,
        retry: false,
    });
    const unsubscribe = review.subscribe(() => undefined);
    try {
        await refreshAfterLand();
        expect(order).toEqual([`review`]);
    } finally {
        unsubscribe();
    }
});
