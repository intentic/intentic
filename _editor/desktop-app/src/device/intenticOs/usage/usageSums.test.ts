import { part, step } from "./figures.testing";
import { partsTogether, wholeOf } from "./usageSums";

const BUSY = step(
    [part(`session/browser`, { cpuMs: 10_000, memory: 1_000, memoryPeak: 1_500, read: 5 })],
    { cpuMs: 60_000, memory: 6_000, celsius: 70, batteryJoules: 300, batteryPercent: 80, cards: [{ card: `intel`, onSeconds: 100, busyMs: 4_000 }] },
);
/** Later, and only a third of it measured. */
const CALM = step(
    [part(`session/browser`, { cpuMs: 2_000, memory: 400, memoryPeak: 500 }), part(`engine`, { cpuMs: 1_000, memory: 200 })],
    { cpuMs: 10_000, memory: 2_000, celsius: 50, batteryPercent: 74, cards: [{ card: `intel`, onSeconds: 50, busyMs: 1_000 }] },
    { at: 100_000, until: 250_000, seconds: 50 },
);

it(`adds up amounts, and holds levels as their mean over the time they were measured, or their highest`, () => {
    const whole = wholeOf([BUSY, CALM]);
    expect(whole).toMatchObject({ at: 0, seconds: 150 });
    expect(whole?.machine).toMatchObject({ cpuMs: 70_000, celsius: 70, batteryJoules: 300, batteryPercent: 74 });
    expect(whole?.machine.memory).toBeCloseTo((6_000 * 100 + 2_000 * 50) / 150);
    expect(whole?.machine.cards).toEqual([{ card: `intel`, onSeconds: 150, busyMs: 5_000 }]);
    const browser = whole?.parts.find((each) => each.part === `session/browser`);
    expect(browser).toMatchObject({ cpuMs: 12_000, memoryPeak: 1_500, read: 5 });
    expect(browser?.memory).toBeCloseTo((1_000 * 100 + 400 * 50) / 150);
    // It ran for a third of the time, so over all of it that is what it held.
    expect(whole?.parts.find((each) => each.part === `engine`)?.memory).toBeCloseTo((200 * 50) / 150);
});

it(`leaves out what nobody measured rather than calling it nothing, and is nothing where no step was measured`, () => {
    const whole = wholeOf([CALM]);
    expect(whole?.machine).not.toHaveProperty(`batteryJoules`);
    expect(whole?.parts[0]).not.toHaveProperty(`read`);
    expect(wholeOf([])).toBeUndefined();
    expect(wholeOf([step([], {}, { seconds: 0 })])).toBeUndefined();
});

it(`makes one of several parts, whose highest memory together nobody knows`, () => {
    const parts = [part(`engine`, { cpuMs: 1, memory: 10, memoryPeak: 20 }), part(`containerd`, { cpuMs: 2, memory: 5, memoryPeak: 9 })];
    expect(partsTogether(parts)).toEqual({ part: `engine`, cpuMs: 3, memory: 15 });
    expect(partsTogether(parts.slice(0, 1))).toEqual(parts[0]!);
    expect(partsTogether([])).toBeUndefined();
});
