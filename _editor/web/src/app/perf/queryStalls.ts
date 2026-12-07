import type { Query, QueryClient } from "@tanstack/vue-query";
import { reportClient } from "../clientDiagnostics";

// A read still pending long past any budget a daemon call has (perf.ts gives one 1.5 s before calling it slow). A view
// whose read never settles draws its skeleton forever, and nothing else anywhere records it: a slow span is filed only
// when the call ends, and this one has not.
export const STALLED_MS = 30_000;

/** Reports each fetch that stays pending past STALLED_MS, once per fetch. Answers the function that stops watching. */
export const watchStalledQueries = (client: QueryClient, now: () => number = Date.now): (() => void) => {
    const cache = client.getQueryCache();
    // One deadline per fetch under way, armed as it starts and dropped as it ends: a window whose reads all settle runs no
    // clock at all (it used to look over every query every ten seconds, for its whole life).
    const deadlines = new Map<string, ReturnType<typeof setTimeout>>();
    const drop = (hash: string): void => {
        clearTimeout(deadlines.get(hash));
        deadlines.delete(hash);
    };

    const report = (query: Query, since: number): void => {
        try {
            // Paused (offline) is waiting for the network on purpose, not stalled; so is a fetch that just ended.
            if (query.state.fetchStatus !== `fetching`) {
                return;
            }
            const pendingMs = now() - since;
            const key = JSON.stringify(query.queryKey).slice(0, 300);
            reportClient(`query.stalled`, `query ${key} still pending after ${Math.round(pendingMs / 1_000)}s`, {
                level: `warn`,
                fields: {
                    key,
                    pendingMs,
                    // Retries under way say the read is failing over and over rather than waiting on one answer.
                    failures: query.state.fetchFailureCount,
                    hasData: query.state.data !== undefined,
                    observers: query.getObserversCount(),
                    hidden: document.visibilityState === `hidden`,
                },
            });
            // allow(silent-catch): watching must never be the thing that fails; a missed stall report is the only cost
        } catch {
            // Nothing to do: the next fetch is watched regardless.
        }
    };

    const watch = (query: Query): void => {
        const hash = query.queryHash;
        if (query.state.fetchStatus !== `fetching`) {
            drop(hash);
            return;
        }
        if (!deadlines.has(hash)) {
            const since = now();
            deadlines.set(
                hash,
                setTimeout(() => report(query, since), STALLED_MS),
            );
        }
    };

    // A fetch begun before the watch: timed from first sight, which only ever reports it later.
    for (const query of cache.getAll()) {
        watch(query);
    }
    const unsubscribe = cache.subscribe((event) => {
        if (event.type === `removed`) {
            drop(event.query.queryHash);
            return;
        }
        if (event.type === `added` || event.type === `updated`) {
            watch(event.query);
        }
    });

    return () => {
        unsubscribe();
        for (const timer of deadlines.values()) {
            clearTimeout(timer);
        }
        deadlines.clear();
    };
};
