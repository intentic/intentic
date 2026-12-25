import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { frontReader } from "./front-reader.js";

// A reader over reads the test answers by hand: `pending` are those under way, `applied` what the window was told.
const byHand = () => {
    const waiting: PromiseWithResolvers<string | undefined>[] = [];
    const applied: string[] = [];
    const reader = frontReader({
        read: () => {
            const read = Promise.withResolvers<string | undefined>();
            waiting.push(read);
            return read.promise;
        },
        apply: (front) => applied.push(front),
        watched: () => false,
    });
    const settle = async (act: (read: PromiseWithResolvers<string | undefined>) => void): Promise<void> => {
        act(waiting.shift()!);
        // Lets the reader's own continuation run before the test looks.
        await new Promise((resolve) => setImmediate(resolve));
    };
    return { reader, applied, settle, pending: () => waiting.length };
};

describe("which tab a window has in front, asked of Chromium", () => {
    test("an ask while one is under way is asked once more after it, never alongside it", async () => {
        const { reader, applied, settle, pending } = byHand();
        reader.schedule();
        reader.schedule();
        reader.schedule();
        expect(pending()).toBe(1);
        await settle((read) => read.resolve("p1"));
        // The asks that came during the first read could have moved the tab after Chromium answered it.
        expect(pending()).toBe(1);
        await settle((read) => read.resolve("p2"));
        expect(pending()).toBe(0);
        expect(applied).toEqual(["p1", "p2"]);
        reader.stop();
    });

    test("no answer, or a read that throws, leaves the last one standing, and a stopped reader applies nothing", async () => {
        const { reader, applied, settle, pending } = byHand();
        reader.schedule();
        await settle((read) => read.resolve(undefined));
        reader.schedule();
        await settle((read) => read.reject(new Error("the browser went away mid-read")));
        expect(applied).toEqual([]);
        reader.schedule();
        await settle((read) => read.resolve("p2"));
        reader.schedule();
        reader.stop();
        await settle((read) => read.resolve("p3"));
        reader.schedule();
        expect(pending()).toBe(0);
        expect(applied).toEqual(["p2"]);
    });

    test("the backstop asks only while someone watches, less often while the answer stays the same, and over again at an event or a new answer", async () => {
        jest.useFakeTimers();
        let watching = false;
        let watchersChanged: (() => void) | undefined;
        const watch = (next: boolean): void => {
            watching = next;
            watchersChanged?.();
        };
        const times: number[] = [];
        const asked = (): number[] => times.splice(0);
        let front = "p1";
        const started = Date.now();
        const reader = frontReader({
            read: async () => {
                times.push((Date.now() - started) / 1_000);
                return front;
            },
            apply: () => undefined,
            watched: () => watching,
            onWatchers: (changed) => {
                watchersChanged = changed;
                return () => (watchersChanged = undefined);
            },
        });
        const pass = (seconds: number): Promise<unknown> => advanceTimersByTimeAsync(seconds * 1_000);
        try {
            await pass(60);
            expect(asked()).toEqual([]);
            // Someone arriving is asked for at once, then after 2, 4, 8 and 16 s, and no further apart than that.
            watch(true);
            await pass(46);
            expect(asked()).toEqual([60, 62, 66, 74, 90, 106]);
            front = "p2";
            await pass(18);
            expect(asked()).toEqual([122, 124]);
            // An event (a tab opening, a person picking one) asks at once and starts the backstop over.
            await pass(1);
            reader.schedule();
            await pass(2);
            expect(asked()).toEqual([125, 127]);
            watch(false);
            await pass(60);
            watch(true);
            await pass(0);
            expect(asked()).toEqual([187]);
            reader.stop();
            expect(watchersChanged).toBeUndefined();
            await pass(60);
            expect(asked()).toEqual([]);
        } finally {
            reader.stop();
            jest.useRealTimers();
        }
    });
});
