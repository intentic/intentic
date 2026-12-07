import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { frontReader } from "./front-reader.js";

// A window's watchers as the window feed counts them, telling the reader each time they come and go.
const hookedWatchers = () => {
    let count = 0;
    let hook: (() => void) | undefined;
    return {
        watched: () => count > 0,
        onWatchers: (changed: () => void) => {
            hook = changed;
            return () => {
                hook = undefined;
            };
        },
        set: (next: number) => {
            count = next;
            hook?.();
        },
        hooked: () => hook !== undefined,
    };
};

// A read the test answers by hand, so what happens while one is under way can be pinned.
const manualReads = () => {
    const waiting: ((front: string | undefined) => void)[] = [];
    return {
        read: () => new Promise<string | undefined>((resolve) => waiting.push(resolve)),
        answer: async (front: string | undefined): Promise<void> => {
            waiting.shift()?.(front);
            // Lets the reader's own continuation run before the test looks.
            await new Promise((resolve) => setImmediate(resolve));
        },
        pending: () => waiting.length,
    };
};

describe("which tab a window has in front, asked of Chromium", () => {
    test("an ask while one is under way is asked once more after it, never alongside it", async () => {
        const reads = manualReads();
        const applied: string[] = [];
        const reader = frontReader({ read: reads.read, apply: (front) => applied.push(front), watched: () => false });
        try {
            reader.schedule();
            reader.schedule();
            reader.schedule();
            expect(reads.pending()).toBe(1);
            await reads.answer("p1");
            // The asks that came during the first read could have moved the tab after Chromium answered it.
            expect(reads.pending()).toBe(1);
            await reads.answer("p2");
            expect(reads.pending()).toBe(0);
            expect(applied).toEqual(["p1", "p2"]);
        } finally {
            reader.stop();
        }
    });

    test("no answer leaves the last one standing, and a stopped reader applies nothing", async () => {
        const reads = manualReads();
        const applied: string[] = [];
        const reader = frontReader({ read: reads.read, apply: (front) => applied.push(front), watched: () => false });
        reader.schedule();
        await reads.answer(undefined);
        expect(applied).toEqual([]);
        reader.schedule();
        reader.stop();
        await reads.answer("p3");
        reader.schedule();
        expect(reads.pending()).toBe(0);
        expect(applied).toEqual([]);
    });

    test("a read that throws leaves the last answer standing, and the next ask still runs", async () => {
        let calls = 0;
        const applied: string[] = [];
        const reader = frontReader({
            read: async () => {
                calls += 1;
                if (calls === 1) {
                    throw new Error("the browser went away mid-read");
                }
                return "p2";
            },
            apply: (front) => applied.push(front),
            watched: () => false,
        });
        try {
            reader.schedule();
            await new Promise((resolve) => setImmediate(resolve));
            expect(applied).toEqual([]);
            reader.schedule();
            await new Promise((resolve) => setImmediate(resolve));
            expect(applied).toEqual(["p2"]);
        } finally {
            reader.stop();
        }
    });

    test("the backstop asks only while someone watches, starting at a watcher's arrival and ending at the last one's leaving", async () => {
        jest.useFakeTimers();
        const watchers = hookedWatchers();
        let reads = 0;
        const reader = frontReader({
            read: async () => {
                reads += 1;
                return "p1";
            },
            apply: () => undefined,
            watched: watchers.watched,
            onWatchers: watchers.onWatchers,
            backstopMs: 1_000,
            backstopMaxMs: 4_000,
        });
        try {
            await advanceTimersByTimeAsync(60_000);
            // A window nobody watches is never asked on a clock.
            expect(reads).toBe(0);
            watchers.set(1);
            await advanceTimersByTimeAsync(0);
            // A watcher arriving is asked for at once.
            expect(reads).toBe(1);
            watchers.set(0);
            await advanceTimersByTimeAsync(60_000);
            expect(reads).toBe(1);
        } finally {
            reader.stop();
            jest.useRealTimers();
        }
    });

    test("the backstop waits longer each time it hears the same answer, and starts over at an event or a new answer", async () => {
        jest.useFakeTimers();
        const watchers = hookedWatchers();
        const times: number[] = [];
        let front = "p1";
        const started = Date.now();
        const reader = frontReader({
            read: async () => {
                times.push(Date.now() - started);
                return front;
            },
            apply: () => undefined,
            watched: watchers.watched,
            onWatchers: watchers.onWatchers,
            backstopMs: 1_000,
            backstopMaxMs: 4_000,
        });
        try {
            watchers.set(1);
            await advanceTimersByTimeAsync(0);
            // At once, then 1 s, 2 s, 4 s apart, and no further apart than 4 s.
            await advanceTimersByTimeAsync(11_000);
            expect(times).toEqual([0, 1_000, 3_000, 7_000, 11_000]);
            // A new answer brings the backstop back to its floor.
            front = "p2";
            await advanceTimersByTimeAsync(4_000);
            expect(times.slice(5)).toEqual([15_000]);
            await advanceTimersByTimeAsync(1_000);
            expect(times.slice(6)).toEqual([16_000]);
            // So does an event (a tab opening, a person picking one): it asks at once, and the backstop starts over.
            await advanceTimersByTimeAsync(500);
            reader.schedule();
            await advanceTimersByTimeAsync(0);
            await advanceTimersByTimeAsync(1_000);
            expect(times.slice(7)).toEqual([16_500, 17_500]);
        } finally {
            reader.stop();
            jest.useRealTimers();
        }
    });

    test("a stopped reader's backstop and its watcher hook are gone", async () => {
        jest.useFakeTimers();
        const watchers = hookedWatchers();
        let reads = 0;
        const reader = frontReader({
            read: async () => {
                reads += 1;
                return "p1";
            },
            apply: () => undefined,
            watched: watchers.watched,
            onWatchers: watchers.onWatchers,
            backstopMs: 1_000,
        });
        try {
            watchers.set(1);
            await advanceTimersByTimeAsync(0);
            reader.stop();
            expect(watchers.hooked()).toBe(false);
            await advanceTimersByTimeAsync(60_000);
            expect(reads).toBe(1);
        } finally {
            jest.useRealTimers();
        }
    });
});
