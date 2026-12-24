import type { Query, QueryClient } from "@tanstack/vue-query";
import { usePollWhile } from "@intentic/ui/async";
import { readHeldBack, readNow } from "../../lib/pushInvalidation";
import { attended } from "./attended";
import { onScreen } from "./onScreen";

// What a window on screen still reads while nobody is using the app (attended.ts). Its timers and its pushed reads stand
// still then, as they do out of sight (onScreen.ts), but it can still be looked at from across the room, so once a minute
// it reads what a push named since the last look and what a timer would have read by now. Nothing else is asked: telling
// Vue Query the window has the focus again would refetch everything on screen that is merely stale.

export const UNATTENDED_LOOK_MS = 60_000;

// The shortest interval anything on screen reads this query at; undefined for a query no timer reads.
const readEvery = (query: Query): number | undefined => {
    const every = query.observers.flatMap(({ options: { refetchInterval } }) => {
        const ms = typeof refetchInterval === `function` ? refetchInterval(query) : refetchInterval;
        return typeof ms === `number` && ms > 0 ? [ms] : [];
    });
    return every.length === 0 ? undefined : Math.min(...every);
};

const readTimed = (client: QueryClient): void => {
    for (const query of client.getQueryCache().findAll({ type: `active` })) {
        const every = readEvery(query);
        if (every !== undefined && Date.now() - Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt) >= every) {
            readNow(client, query);
        }
    }
};

/** Reads once a minute while the window is on screen and nobody is using the app; once, at boot (main.ts). */
export const startUnattendedReads = (client: QueryClient): void => {
    // allow(product-polling): stands in for every timer on the page at one look a minute; runs only on screen with nobody using the app
    usePollWhile(() => onScreen.value && !attended.value, {
        everyMs: UNATTENDED_LOOK_MS,
        immediate: false,
        visible: onScreen,
        check: () => {
            readHeldBack();
            readTimed(client);
        },
    });
};
