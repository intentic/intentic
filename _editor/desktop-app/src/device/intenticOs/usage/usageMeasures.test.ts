import type { IntenticOsUsageStep } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { example, GOLDEN } from "../golden.testing";
import { part, step } from "./figures.testing";
import { linesOf, type Measure, measuresHere, memoryHeld, rowsOf } from "./usageMeasures";
import { wholeOf, type Whole } from "./usageSums";

const wholeIn = (steps: readonly IntenticOsUsageStep[]): Whole => {
    const whole = wholeOf(steps);
    if (whole === undefined) {
        throw new Error(`nothing was measured`);
    }
    return whole;
};
const amounts = (steps: readonly IntenticOsUsageStep[], measure: Measure, names = {}): [string, number][] =>
    rowsOf(wholeIn(steps), steps, measure, names).map(({ key, amount }) => [key, Math.round(amount)]);

it(`has a figure for the graphics and the battery only where the computer has them`, () => {
    expect(measuresHere(wholeIn(example(GOLDEN.usage, 0).steps))).toEqual([`processor`, `memory`, `graphics`, `disk`, `network`, `battery`]);
    expect(measuresHere(wholeIn([step([])]))).toEqual([`processor`, `memory`, `disk`, `network`]);
});

it(`lists the heaviest first and what belongs to no part last, whatever it came to`, () => {
    const parts = [part(`clock`, { cpuMs: 1_000 }), part(`unexplained`, { cpuMs: 30_000 }), part(`session/browser`, { cpuMs: 9_000 }), part(`network`, { cpuMs: 10_000 })];
    expect(amounts([step(parts)], `processor`)).toEqual([[`system`, 11_000], [`browser`, 9_000], [`unexplained`, 30_000]]);
});

it(`says it when the parts add up to more than the whole, and not when they add up exactly`, () => {
    const [browser, stray] = [part(`session/browser`, { cpuMs: 9_000 }), part(`unexplained`, { cpuMs: -400 })];
    expect(amounts([step([browser, stray])], `processor`)).toEqual([[`browser`, 9_000], [`unexplained`, -400]]);
    expect(amounts([step([browser, part(`unexplained`)])], `processor`)).toEqual([[`browser`, 9_000]]);
});

it(`counts memory without the copies of files, which the bar shows past what is held`, () => {
    const steps = [step([part(`session/browser`, { memory: 1_000, cache: 400 }), part(`kernel/files`, { memory: 900 }), part(`clock`, { memory: 100 })])];
    expect(amounts(steps, `memory`)).toEqual([[`browser`, 600], [`system`, 100]]);
    expect(memoryHeld(wholeIn(steps))).toBe(4_000 - 400 - 900);
    expect(rowsOf(wholeIn(steps), steps, `memory`, {}).map(({ bar, held }) => [bar, held])).toEqual([[1, 0.6], [1, 0.1]]);
});

it(`closes the books of the disk and the network itself, where nothing says what is left`, () => {
    const steps = [step([part(`session/browser`, { read: 30, written: 10, received: 7 })], { read: 50, written: 10, received: 7 })];
    expect(amounts(steps, `disk`)).toEqual([[`browser`, 40], [`unexplained`, 20]]);
    expect(amounts(steps, `network`)).toEqual([[`browser`, 7]]);
});

it(`shares the battery out by who kept the processor and the cards busy, of the time on battery alone`, () => {
    const parts = [part(`session/browser`, { cpuMs: 30_000, graphicsMs: 100 }), part(`session/app`, { cpuMs: 10_000 }), part(`unexplained`)];
    const onBattery = step(parts, { packageJoules: 400, batteryJoules: 1_000, batteryPercent: 60, cards: [{ card: `intel`, onSeconds: 100, joules: 100 }] });
    const onMains = step(parts, { packageJoules: 9_000, batteryPercent: 100 });
    expect(amounts([onMains, onBattery], `battery`)).toEqual([[`browser`, 400], [`app`, 100], [`unexplained`, 500]]);
    expect(amounts([onMains], `battery`)).toEqual([]);
});

it(`opens a line that stands for several into its parts, and one part into the programs it ran`, () => {
    const usage = example(GOLDEN.usage, 0);
    const rows = rowsOf(wholeIn(usage.steps), usage.steps, `processor`, usage.names ?? {});
    const browser = rows.find((row) => row.family === `browser`);
    expect(browser && linesOf(browser, usage, `processor`)).toEqual([{ name: `browser: page`, count: 7, amount: 88_000, cpuMs: 88_000, memory: 612_368_384 }]);
    const docker = [part(`containerd`, { cpuMs: 1_000, memory: 5 }), part(`engine`, { cpuMs: 9_000, memory: 9, cache: 2 })];
    const [row] = rowsOf(wholeIn([step(docker)]), [step(docker)], `processor`, {});
    expect(row && linesOf(row, { programs: [] }, `processor`)).toEqual([
        { name: `engine`, amount: 9_000, cpuMs: 9_000, memory: 7 },
        { name: `containerd`, amount: 1_000, cpuMs: 1_000, memory: 5 },
    ]);
});

it(`says nothing of a sandbox's programs where all it knows is that there were some`, () => {
    const steps = [step([part(`work/aaa`, { cpuMs: 5 })])];
    const [row] = rowsOf(wholeIn(steps), steps, `processor`, { "work/aaa": `Harbor` });
    const program = { part: `work/aaa`, program: `another program`, cpuMs: 5, memory: 1, memoryPeak: 1, count: 3, ended: 0 };
    expect(row && linesOf(row, { programs: [program] }, `processor`)).toEqual([]);
});
