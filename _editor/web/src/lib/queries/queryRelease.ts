import type { Query, QueryCacheNotifyEvent, QueryClient } from "@tanstack/vue-query";

/* A CACHED ANSWER KEEPS NOTHING OF THE VIEW THAT ASKED FOR IT. A query holds the options of whichever observer set them
   last, and their functions (the fetch, a `select`, a computed interval) close over that view's own state, so the cache
   held the component and its whole DOM: for five minutes after it closed, and for as long as anything else read the same
   answer where that never went idle. Twelve chats opened and closed left 1,643 nodes and 3.2 MB behind (2026-12-22).
   So the last observer to leave takes its functions with it, and one that leaves others behind hands the query to one of
   them. Nothing asks an unobserved query to fetch by itself (a push only marks it stale), and whoever reads it next
   brings its own options, as they do for an answer restored from disk, which has none. */

// Functions the query itself still reads with nobody watching: how an answer is compared, hashed and stored, and whether
// a failed one is tried again. They belong to the client's defaults or to the procedure, never to a view.
const KEPT = new Set([`structuralSharing`, `queryKeyHashFn`, `persister`, `retry`, `retryDelay`]);

const release = (query: Query): void => {
    query.options = Object.fromEntries(Object.entries(query.options).filter(([name, value]) => typeof value !== `function` || KEPT.has(name)));
};

const onCacheEvent = (event: QueryCacheNotifyEvent): void => {
    const { query } = event;
    if (event.type === `observerRemoved`) {
        const standing = query.observers.findLast((observer) => typeof observer.options.queryFn === `function`);
        if (standing !== undefined && query.options.queryFn === event.observer.options.queryFn) {
            query.setOptions(standing.options);
        }
    }
    // A fetch still under way reads its function again if it was waiting for the network, so it is let go once it lands.
    const settled =
        event.type === `observerRemoved` || (event.type === `updated` && (event.action.type === `success` || event.action.type === `error`));
    if (settled && query.observers.length === 0 && query.state.fetchStatus === `idle`) {
        release(query);
    }
};

/** Has `client`'s cached answers let go of the views that asked for them. */
export const releaseUnobserved = (client: QueryClient): void => {
    client.getQueryCache().subscribe(onCacheEvent);
};
