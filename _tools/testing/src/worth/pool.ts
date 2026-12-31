import { setTimeout as sleep } from "node:timers/promises";
import { askFree } from "../../../constants/src/memory-room.mjs";

// Left free for everything else this machine is doing.
const SPARE_BYTES = 4 * 1024 ** 3;

// What the sandbox may still take, which is less than what its machine has free. Unknown is room enough.
const isShort = async (): Promise<boolean> => ((await askFree()).freeBytes ?? Number.POSITIVE_INFINITY) < SPARE_BYTES;

/** `each` over `items`, `jobs` at a time and fewer where memory is short; starts no more once `until` says so. */
export const pool = async <T>(
    items: readonly T[],
    jobs: number,
    each: (item: T) => Promise<void>,
    until: () => boolean = () => false,
): Promise<void> => {
    let next = 0;
    let running = 0;
    const worker = async (): Promise<void> => {
        while (next < items.length && !until()) {
            // One is always let through, or a machine that stays full would never be done.
            if (running > 0 && (await isShort())) {
                await sleep(1_000);
                continue;
            }
            const item = items[next];
            next += 1;
            running += 1;
            if (item !== undefined) {
                await each(item);
            }
            running -= 1;
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, items.length)) }, worker));
};
