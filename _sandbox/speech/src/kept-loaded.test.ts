import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { keepLoaded } from "./kept-loaded.js";

/* A model kept in memory for a microphone that waits for its name: loaded at once, and again whenever it goes away. */

// A model that loads when asked unless `failing`, and that a test can take out of memory.
const model = () => {
    let clock = 0;
    let inMemory = false;
    let listener: (() => void) | undefined;
    const state = { loads: 0, failing: false };
    const release = keepLoaded({
        load: async () => {
            state.loads += 1;
            if (state.failing) {
                throw new Error("no room");
            }
            inMemory = true;
        },
        loaded: () => inMemory,
        subscribe: (told) => {
            listener = told;
            return () => (listener = undefined);
        },
        now: () => clock,
    });
    return {
        state,
        release,
        listening: () => listener !== undefined,
        die: () => {
            inMemory = false;
            listener?.();
        },
        pass: async (ms: number) => {
            clock += ms;
            await advanceTimersByTimeAsync(ms);
        },
    };
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("it is loaded at once, and a second later when its process dies after a long stay", async () => {
    const { state, die, pass } = model();
    await pass(0);
    expect(state.loads).toBe(1);
    await pass(10 * 60_000);
    die();
    await pass(1000);
    expect(state.loads).toBe(2);
    await pass(10 * 60_000);
    die();
    await pass(1000);
    expect(state.loads).toBe(3);
});

test("one that keeps going away, or cannot be loaded, is tried less and less often, five minutes apart at most", async () => {
    const { state, die, pass } = model();
    await pass(0);
    die();
    await pass(1000);
    die();
    await pass(1000);
    expect(state.loads).toBe(2);
    state.failing = true;
    await pass(1000);
    expect(state.loads).toBe(3);
    // 4, 8, 16 ... 256 s after the last, then every five minutes.
    await pass(508_000);
    expect(state.loads).toBe(3 + 7);
    await pass(15 * 60_000);
    expect(state.loads).toBe(3 + 7 + 3);
});

test("let go, it is not loaded again and hears of nothing", async () => {
    const { state, die, release, listening, pass } = model();
    await pass(0);
    die();
    release();
    expect(listening()).toBe(false);
    await pass(10 * 60_000);
    expect(state.loads).toBe(1);
});
