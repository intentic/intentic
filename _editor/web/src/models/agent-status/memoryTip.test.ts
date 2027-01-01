import { judge, type MemoryReading } from "@intentic/constants/memory-room";
import { memoryReading } from "../../features/chat/transcript/held/heldQueue";
import { memoryShare, memoryTip } from "./memoryTip";

// The figures are read out of the daemon's own sentence, so every case asks the daemon's `judge` for that sentence
// rather than typing one: a change to its wording fails here instead of emptying the hover.
const GIB = 1024 ** 3;
const sentence = (over: Partial<MemoryReading>, reservedGib = 0): string => {
    const reading = { limitBytes: 18 * GIB, usedBytes: 17.6 * GIB, swapBytes: 0, stallPercent: 0, oomKills: 0, ...over };
    const { diagnosis } = judge(reading, { workload: `agentRuntime`, attended: true, reservedBytes: reservedGib * GIB });
    return memoryReading(`${diagnosis!}. Starting another agent now can slow the running ones down.`);
};

it.each<[string, string, Record<string, string>, string | undefined]>([
    [`plain use`, sentence({}), { Used: `17.6 GiB`, Limit: `18.0 GiB` }, `17.6/18.0 GiB`],
    [`swap in play, beside other work`, sentence({ usedBytes: 11.5 * GIB, swapBytes: 4.1 * GIB, limitBytes: 12 * GIB }, 6), { "In RAM": `7.4 GiB`, Swapped: `4.1 GiB`, Limit: `12.0 GiB`, Reserved: `6.0 GiB` }, `13.4/12.0 GiB`],
    // Half the memory unused and still no room: two turns had just started (2027-01-01).
    [`room promised to turns that just started`, sentence({ usedBytes: 1.8 * GIB, limitBytes: 3.7 * GIB }, 1.5), { Used: `1.8 GiB`, Limit: `3.7 GiB`, Reserved: `1.5 GiB` }, `3.3/3.7 GiB`],
    // Once swap is full the swapped part counts against the limit: "12.0/20.0 GiB" would read as room to spare.
    [`swap full`, sentence({ limitBytes: 20 * GIB, usedBytes: 22 * GIB, swapBytes: 10 * GIB, swapLimitBytes: 10 * GIB }), { "In RAM": `12.0 GiB`, Swapped: `10.0 GiB`, Limit: `20.0 GiB` }, `22.0/20.0 GiB`],
    [`a machine that ran out`, sentence({ usedBytes: 8 * GIB, availableBytes: 0.5 * GIB }, 2), { "Host free": `0.5 GiB`, Reserved: `2.0 GiB` }, undefined],
    [`a stall`, sentence({ usedBytes: 2 * GIB, stallPercent: 45 }), { Stalled: `45%` }, undefined],
    [`a sentence with no figures`, `Sandbox memory is low.`, {}, undefined],
])(`reads %s off the sandbox's sentence`, (_name, said, figures, share) => {
    expect(Object.fromEntries((memoryTip(said)?.rows ?? []).map((row) => [row.label, row.value]))).toEqual(figures);
    expect(memoryShare(said)).toBe(share);
});
