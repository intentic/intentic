import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createTreeHeal } from "./tree-heal.js";

// When the resident tree is listed again: soon after a watcher error, once a while after activity, never while idle.

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("an idle tree is never listed again", async () => {
    let rebuilds = 0;
    const heal = createTreeHeal(() => (rebuilds += 1), 600_000);
    await advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(rebuilds).toBe(0);
    heal.stop();
});

test("activity lists it once, that long after the first move, however many moves follow", async () => {
    let rebuilds = 0;
    const heal = createTreeHeal(() => (rebuilds += 1), 600_000);
    heal.active();
    await advanceTimersByTimeAsync(300_000);
    heal.active();
    heal.active();
    await advanceTimersByTimeAsync(299_999);
    expect(rebuilds).toBe(0);
    await advanceTimersByTimeAsync(1);
    expect(rebuilds).toBe(1);
    // Quiet again: nothing more.
    await advanceTimersByTimeAsync(60 * 60_000);
    expect(rebuilds).toBe(1);
    heal.stop();
});

test("a watcher error lists it within a second, a burst of them once, and takes the place of a pending heal", async () => {
    let rebuilds = 0;
    const heal = createTreeHeal(() => (rebuilds += 1), 600_000);
    heal.active();
    heal.dropped();
    heal.dropped();
    await advanceTimersByTimeAsync(1_000);
    expect(rebuilds).toBe(1);
    await advanceTimersByTimeAsync(60 * 60_000);
    expect(rebuilds).toBe(1);
    heal.stop();
});

test("a stop drops what was pending", async () => {
    let rebuilds = 0;
    const heal = createTreeHeal(() => (rebuilds += 1), 600_000);
    heal.active();
    heal.stop();
    await advanceTimersByTimeAsync(60 * 60_000);
    expect(rebuilds).toBe(0);
});
