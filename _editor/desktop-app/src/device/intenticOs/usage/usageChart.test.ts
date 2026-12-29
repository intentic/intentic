import { part, step } from "./figures.testing";
import { busiestOf, busyNow, drawingOf } from "./usageChart";

const WORDS = { total: `Whole computer`, cardOf: (card: string) => card.toUpperCase() };
const OFF = step([], {}, { seconds: 0 });
const at = (cpuMs: number, browser: number) => step([part(`session/browser`, { cpuMs: browser }), part(`unexplained`, { cpuMs: -5 })], { cpuMs });

it(`draws all of the computer in percent, with a gap where it was off`, () => {
    expect(drawingOf([at(50_000, 0), OFF, at(3_000, 0)], `processor`, WORDS)).toEqual({ series: [{ name: `Whole computer`, values: [25, null, 1.5] }], unit: `%` });
});

it(`draws the open line of the list beside it, and never less than nothing`, () => {
    const open = (name: string, ...parts: string[]) => drawingOf([at(50_000, 20_000)], `processor`, WORDS, { name, parts: new Set(parts) }).series[1];
    expect(open(`Browser`, `session/browser`)).toEqual({ name: `Browser`, values: [10] });
    expect(open(`Unexplained`, `unexplained`)).toEqual({ name: `Unexplained`, values: [0] });
});

it(`scales bytes to what they come to, and memory to all there is of it`, () => {
    const mebibytes = 1024 ** 2;
    expect(drawingOf([step([], { read: 200 * mebibytes, written: 100 * mebibytes })], `disk`, WORDS)).toEqual({
        series: [{ name: `Whole computer`, values: [3] }],
        unit: ` MB/s`,
    });
    expect(drawingOf([step([], { memory: 6 * 1024 * mebibytes, memoryTotal: 16 * 1024 * mebibytes })], `memory`, WORDS)).toEqual({
        series: [{ name: `Whole computer`, values: [6] }],
        unit: ` GiB`,
        limit: [0, 16],
    });
});

it(`draws each graphics card that says how busy it is, and the battery by itself whatever line is open`, () => {
    const cards = [{ card: `intel`, onSeconds: 100, busyMs: 20_000 }, { card: `nvidia`, onSeconds: 0 }];
    expect(drawingOf([step([], { cards })], `graphics`, WORDS).series).toEqual([{ name: `INTEL`, values: [20] }]);
    const battery = drawingOf([step([], { batteryPercent: 71 })], `battery`, WORDS, { name: `Browser`, parts: new Set([`session/browser`]) });
    expect(battery).toEqual({ series: [{ name: `Whole computer`, values: [71] }], unit: `%`, limit: [0, 100] });
});

it(`finds how busy the processor was at most, and is now where the last step is short enough to call that`, () => {
    expect(busiestOf([at(50_000, 0), OFF, at(80_000, 0), at(20_000, 0)])).toBe(40);
    expect(busiestOf([OFF])).toBeUndefined();
    expect(busyNow([at(80_000, 0), at(20_000, 0)])).toBe(10);
    expect(busyNow([at(80_000, 0), OFF])).toBeUndefined();
    expect(busyNow([step([], {}, { until: 3_600_000, seconds: 3_600 })])).toBeUndefined();
});
