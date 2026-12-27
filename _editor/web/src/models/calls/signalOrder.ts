import { sleep } from "@intentic/base/async";
import type { LiveSignal } from "@intentic/sandbox-contract/schemas/s2s";

// WHAT ONE BROWSER HEARS FROM ANOTHER over the sandboxes, put back in the order it was said: the requests that carry it
// cross, are sent again when one fails, and are read again by a stream that dropped. Each is handed on once.

// How long one that is missing is waited for before what came after it goes on without it.
const GAP_MS = 4_000;

export const inOrder = (hand: (signal: LiveSignal) => void) => {
    let next = 0;
    const early = new Map<number, LiveSignal>();
    let gap: ReturnType<typeof setTimeout> | undefined;
    const drain = (): void => {
        clearTimeout(gap);
        for (let signal = early.get(next); signal !== undefined; signal = early.get(next)) {
            early.delete(next);
            next += 1;
            hand(signal);
        }
        if (early.size > 0) {
            gap = setTimeout(() => {
                next = Math.min(...early.keys());
                drain();
            }, GAP_MS);
        }
    };
    return {
        hear: (signal: LiveSignal): void => {
            if (signal.seq >= next && !early.has(signal.seq)) {
                early.set(signal.seq, signal);
                drain();
            }
        },
        stop: (): void => clearTimeout(gap),
    };
};

// How long a batch that did not go is tried again, and how long after the first failure it is given up.
const AGAIN_MS = [250, 1_000, 2_000, 4_000];
const GIVE_UP_MS = 30_000;
const BATCH = 64;

/**
 * What this browser says, sent a request at a time: the first at once, and whatever is said while one is under way goes
 * together in the next, so a dozen addresses found in the same moment cost one or two requests. Held until `open`.
 */
export const outbox = (send: (signals: LiveSignal[]) => Promise<void>, over: (error: unknown) => boolean) => {
    const waiting: LiveSignal[] = [];
    let opened = false;
    let busy = false;
    const closing = new AbortController();
    const run = async (): Promise<void> => {
        if (busy || !opened) {
            return;
        }
        busy = true;
        let failures = 0;
        let since = 0;
        // allow(product-polling): a request that failed, made again further apart each time and given up after GIVE_UP_MS.
        while (waiting.length > 0 && !closing.signal.aborted) {
            const batch = waiting.slice(0, BATCH);
            try {
                await send(batch);
                waiting.splice(0, batch.length);
                failures = 0;
            } catch (error) {
                since = failures === 0 ? Date.now() : since;
                if (over(error) || Date.now() - since > GIVE_UP_MS) {
                    waiting.splice(0, batch.length);
                    failures = 0;
                    continue;
                }
                await sleep(AGAIN_MS[Math.min(failures, AGAIN_MS.length - 1)] ?? 0, { signal: closing.signal });
                failures += 1;
            }
        }
        busy = false;
    };
    return {
        say: (signal: LiveSignal): void => {
            waiting.push(signal);
            void run();
        },
        /** Everything said so far, for the request that opens the way to carry, and what follows goes by itself. */
        take: (): LiveSignal[] => waiting.splice(0, BATCH),
        open: (): void => {
            opened = true;
            void run();
        },
        stop: (): void => closing.abort(),
    };
};
