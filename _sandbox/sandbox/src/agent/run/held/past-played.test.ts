import { setImmediate } from "node:timers/promises";
import { PastPlayed } from "./past-played.js";

// What a call of a taken-over agent waits for before anything of it is drawn.

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const watched = (said: number) => {
    const past = new PastPlayed(said);
    const seen = { done: false };
    void past.done.then(() => (seen.done = true));
    const after = async (ms: number): Promise<boolean> => {
        jest.advanceTimersByTime(ms);
        await setImmediate();
        return seen.done;
    };
    return { past, after };
};

test("is over as the loop is done with the last of it", async () => {
    const { past, after } = watched(100);
    past.allHanded();
    past.reached(99);
    expect(await after(0)).toBe(false);
    past.reached(100);
    expect(await after(0)).toBe(true);
});

test("is over once nothing more comes of it, however long some of it is on its way", async () => {
    const { past, after } = watched(100);
    past.moved();
    expect(await after(5_000)).toBe(false);
    past.allHanded();
    expect(await after(200)).toBe(false);
    past.moved();
    expect(await after(200)).toBe(false);
    expect(await after(60)).toBe(true);
});
