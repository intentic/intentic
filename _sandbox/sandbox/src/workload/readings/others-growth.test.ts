import type { MemoryReading } from "@intentic/constants/memory-room";
import { othersGrowthOf } from "./others-growth.js";

const GIB = 1024 ** 3;

// A look `seconds` in: what the machine has available, what this sandbox holds, and how much of that is in swap.
const look = (seconds: number, availableGib: number | undefined, usedGib: number, swapGib = 0) => {
    const reading: MemoryReading = {
        limitBytes: 42 * GIB,
        usedBytes: usedGib * GIB,
        swapBytes: swapGib * GIB,
        stallPercent: 0,
        oomKills: undefined,
        availableBytes: availableGib === undefined ? undefined : availableGib * GIB,
    };
    return { at: seconds * 1_000, reading };
};
type Look = ReturnType<typeof look>;

test.each<[what: string, now: Look, recent: Look[], gib: number]>([
    ["the machine does not say what it has", look(60, undefined, 20), [look(0, 12, 20)], 0],
    ["nothing was read before", look(60, 12, 20), [], 0],
    ["available memory fell by what this sandbox grew", look(60, 8, 24), [look(0, 12, 20)], 0],
    ["this sandbox's pages went to swap, and a neighbour took their room", look(60, 12, 20, 3), [look(0, 12, 20)], 3],
    ["a neighbour took 1.5 GiB beside it", look(60, 8.5, 22), [look(0, 12, 20)], 1.5],
    ["a neighbour gave memory back", look(60, 14, 20), [look(0, 12, 20)], 0],
    ["a neighbour took 10 GiB", look(60, 2, 20), [look(0, 12, 20)], 4],
    ["what it took is three minutes old", look(180, 8, 20), [look(0, 12, 20), look(100, 8, 20)], 0],
])("others' growth on the machine, where %s", (_what, now, recent, gib) => {
    expect(othersGrowthOf(now, recent) / GIB).toBeCloseTo(gib, 6);
});

