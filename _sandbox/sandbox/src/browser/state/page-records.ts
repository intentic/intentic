import { within } from "@intentic/base/async";

// Who waits for a page's record (recordOfPage), by the page: the window's `page` event registers it (watchPage,
// browser-sessions.ts), which tells them through pageRecorded.
const recordWaiters = new WeakMap<WeakKey, Set<() => void>>();

// The window just registered `page` among its tabs: whoever waits for its record hears so now.
export const pageRecorded = <P extends WeakKey>(page: P): void => {
    for (const heard of recordWaiters.get(page) ?? []) {
        heard();
    }
};

/**
 * The record `page` became in its window: at once when the window's `page` event has registered it, else as it does,
 * undefined if that has not happened within `ms`.
 */
export const recordOfPage = async <P extends WeakKey, E extends { readonly page: P }>(
    record: { readonly pages: ReadonlyMap<string, E> },
    page: P,
    ms: number,
): Promise<E | undefined> => {
    const find = (): E | undefined => [...record.pages.values()].find((entry) => entry.page === page);
    const found = find();
    if (found !== undefined) {
        return found;
    }
    const waiting = recordWaiters.get(page) ?? new Set();
    recordWaiters.set(page, waiting);
    let heard = (): void => undefined;
    const registered = new Promise<void>((resolve) => {
        heard = resolve;
    });
    waiting.add(heard);
    try {
        await within(registered, ms, undefined, { unref: true });
        return find();
    } finally {
        waiting.delete(heard);
        if (waiting.size === 0) {
            recordWaiters.delete(page);
        }
    }
};

// How many closed tabs a window keeps the records of, for its strip once it has finished: each holds its Playwright page,
// about 15 KB, and the person's own window stays open for months.
const CLOSED_KEPT = 50;

/** Lets go of a window's oldest closed tabs past CLOSED_KEPT; the one its label is read off stays. */
export const forgetOldClosed = (record: {
    readonly pages: Map<string, { readonly id: string; readonly closed: boolean }>;
    readonly lastPageId: string | undefined;
}): void => {
    const closed = [...record.pages.values()].filter((entry) => entry.closed && entry.id !== record.lastPageId);
    for (const entry of closed.slice(0, Math.max(0, closed.length - CLOSED_KEPT))) {
        record.pages.delete(entry.id);
    }
};
