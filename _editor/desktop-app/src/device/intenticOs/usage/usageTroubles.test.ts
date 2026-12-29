import type { IntenticOsPartUsage, IntenticOsUsage, IntenticOsUsageStep } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { part, step } from "./figures.testing";
import { wholeOf } from "./usageSums";
import { type Trouble, troublesOf } from "./usageTroubles";

const found = (
    { parts = [], machine = {}, ...rest }: { parts?: readonly IntenticOsPartUsage[]; machine?: Partial<IntenticOsUsageStep[`machine`]> } & Partial<Pick<IntenticOsUsage, `stores` | `captures`>>,
): readonly Trouble[] => {
    const whole = wholeOf([step(parts, machine, { at: 1_000, until: 101_000 })]);
    return whole === undefined ? [] : troublesOf({ captures: [], ...rest }, whole);
};
const stores = (free: number): NonNullable<IntenticOsUsage[`stores`]> => ({ at: 0, total: 1_000, free, images: 0, buildCache: 0, containers: 0, logs: 0 });

it(`has nothing to say of a computer at work with room to spare`, () => {
    expect(found({ stores: stores(300), parts: [part(`unexplained`, { cpuMs: 900, memory: 50 })] })).toEqual([]);
});

it(`tells what ran short, worst first`, () => {
    expect(found({ machine: { memory: 7_600 } })).toEqual([{ kind: `memory`, used: 7_600, total: 8_000 }]);
    expect(
        found({ stores: stores(40), machine: { cpuMs: 190_000, throttledMs: 3_000, waited: { cpuMs: 0, memoryMs: 9_000, diskMs: 0 } } }),
    ).toEqual([{ kind: `memoryWaits`, seconds: 9 }, { kind: `disk`, free: 40 }, { kind: `heat`, seconds: 3 }, { kind: `processor`, share: 0.95 }]);
});

it(`does not count copies of files as memory in use`, () => {
    expect(found({ machine: { memory: 7_900 }, parts: [part(`kernel/files`, { memory: 3_000 })] })).toEqual([]);
});

it(`tells of a large part that belongs to nothing, either way, and not of a tenth of next to nothing`, () => {
    const stray = (cpuMs: number, memory = 0) => [part(`unexplained`, { cpuMs, memory })];
    expect(found({ parts: stray(20_000) })).toEqual([{ kind: `unexplained`, processor: 0.1 }]);
    expect(found({ parts: stray(-20_000, 900) })).toEqual([{ kind: `unexplained`, processor: 0.1, memory: 900 }]);
    expect(found({ parts: stray(500), machine: { cpuMs: 1_000 } })).toEqual([]);
    expect(found({ parts: stray(0, 1_000) })).toEqual([{ kind: `unexplained`, memory: 1_000 }]);
});

it(`tells of the newest closer look of each cause in the time shown, unless a figure already says it or it was asked for`, () => {
    const captures: IntenticOsUsage[`captures`] = [
        { at: 500, why: `heat` },
        { at: 2_000, why: `memory` },
        { at: 9_000, why: `memory` },
        { at: 3_000, why: `asked` },
        { at: 4_000, why: `processor` },
    ];
    expect(found({ captures })).toEqual([{ kind: `looked`, why: `memory`, at: 9_000 }, { kind: `looked`, why: `processor`, at: 4_000 }]);
    expect(found({ captures, machine: { cpuMs: 190_000 } }).map(({ kind }) => kind)).toEqual([`processor`, `looked`]);
});
