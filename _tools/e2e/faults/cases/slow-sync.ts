import { SLOW_SYNC_MS, slowDiskBox, underSlowSyncs } from "@intentic/testing/sandbox-box";
import { faultCase } from "../case.js";

const PAUSE_MOST_MS = 100;

export const slowSync = faultCase({
    name: "slow-sync",
    breaks: `every sync of the disk takes ${String(SLOW_SYNC_MS)} ms longer while the daemon writes state`,
    alone: true,
    checks: {
        pause: {
            expect: `the daemon's loop never pauses longer than ${String(PAUSE_MOST_MS)} ms`,
            today: "fails",
            because:
                "the conversations database is written on the daemon's one thread, which waits for SQLite's syncs, three in a row when it folds its log in",
            holdsWith: ["store-thread"],
        },
    },
    run: async (bench) => {
        const { worstPauseMs, longPauses, writes } = await underSlowSyncs(await slowDiskBox({ ...bench, name: "slow-sync" }));
        return {
            pause: {
                held: worstPauseMs <= PAUSE_MOST_MS,
                saw: `${String(worstPauseMs)} ms at the longest, ${String(longPauses)} past 100 ms in ${String(writes.sent)} writes`,
                figures: { worstPauseMs, longPauses },
            },
        };
    },
});
