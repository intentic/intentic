import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { rerunner, untilReady } from "./until-ready.js";

// A server's readiness asked on what says it may have come up, never on a clock: once at the start, once per event, and
// once more at the deadline.

const events = () => {
    let fire: (() => void) | undefined;
    let unhooked = false;
    return {
        watch: (changed: () => void) => {
            fire = changed;
            return () => {
                unhooked = true;
            };
        },
        fire: () => fire?.(),
        unhooked: () => unhooked,
    };
};

describe("untilReady", () => {
    test("answers at once when the server is already up, and unhooks its watch", async () => {
        const heard = events();
        expect(await untilReady({ check: async () => true, watch: heard.watch, timeoutMs: 5_000 })).toBe(true);
        expect(heard.unhooked()).toBe(true);
    });

    test("asks again only when an event comes, and answers on the check that passes", async () => {
        jest.useFakeTimers();
        try {
            let up = false;
            let checks = 0;
            const heard = events();
            const ready = untilReady({
                check: async () => {
                    checks += 1;
                    return up;
                },
                watch: heard.watch,
                timeoutMs: 5_000,
            });
            await advanceTimersByTimeAsync(4_000);
            // Four seconds of nothing happening cost the one check at the start.
            expect(checks).toBe(1);
            up = true;
            heard.fire();
            expect(await ready).toBe(true);
            expect(checks).toBe(2);
            expect(heard.unhooked()).toBe(true);
        } finally {
            jest.useRealTimers();
        }
    });

    test("an event during a check asks once more after it, so a change is never lost to a check in flight", async () => {
        let calls = 0;
        const heard = events();
        let release: (() => void) | undefined;
        const ready = untilReady({
            check: async () => {
                calls += 1;
                if (calls === 1) {
                    // The first check is slow, and an event arrives while it runs.
                    await new Promise<void>((resolve) => (release = resolve));
                    return false;
                }
                return true;
            },
            watch: heard.watch,
            timeoutMs: 5_000,
        });
        heard.fire();
        release?.();
        expect(await ready).toBe(true);
        expect(calls).toBe(2);
    });

    test("the process exiting ends the wait as a no, without waiting for the deadline", async () => {
        jest.useFakeTimers();
        try {
            let exit: (() => void) | undefined;
            const gone = new Promise<void>((resolve) => (exit = resolve));
            const ready = untilReady({ check: async () => false, watch: events().watch, gone, timeoutMs: 5_000 });
            exit?.();
            expect(await ready).toBe(false);
        } finally {
            jest.useRealTimers();
        }
    });

    test("at the deadline it looks once more: up without a word still counts, and down is a no", async () => {
        jest.useFakeTimers();
        try {
            let up = false;
            const silent = untilReady({ check: async () => up, watch: events().watch, timeoutMs: 1_000 });
            await advanceTimersByTimeAsync(500);
            up = true;
            await advanceTimersByTimeAsync(500);
            expect(await silent).toBe(true);
            const never = untilReady({ check: async () => false, watch: events().watch, timeoutMs: 1_000 });
            await advanceTimersByTimeAsync(1_000);
            expect(await never).toBe(false);
        } finally {
            jest.useRealTimers();
        }
    });
});

describe("rerunner", () => {
    test("a burst of triggers during a run costs one more run, which sees the last of them", async () => {
        const runs: number[] = [];
        let latest = 0;
        let release: (() => void) | undefined;
        const trigger = rerunner(async () => {
            runs.push(latest);
            if (runs.length === 1) {
                await new Promise<void>((resolve) => (release = resolve));
            }
        });
        latest = 1;
        trigger();
        latest = 2;
        trigger();
        latest = 3;
        trigger();
        release?.();
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
        expect(runs).toEqual([1, 3]);
    });
});
