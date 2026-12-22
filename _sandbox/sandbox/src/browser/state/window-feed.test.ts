import { hearWindow, nextSeq, onWindowWatchers, streamWindow, watchWindow, windowChanged, windowWatched } from "./window-feed.js";

describe("a browser window's changes, told to whoever watches it", () => {
    test("seq only rises, and starts at the clock so a restarted daemon's is still the higher", () => {
        const before = Date.now();
        const first = nextSeq();
        const second = nextSeq();
        expect(first).toBeGreaterThanOrEqual(before);
        expect(second).toBeGreaterThan(first);
    });

    test("a change raises the window's seq and reaches its watchers until they stop", () => {
        const window = { name: "browser-feed1", seq: 0 };
        const heard: number[] = [];
        const stop = watchWindow(window.name, () => heard.push(window.seq));
        expect(windowWatched(window.name)).toBe(true);
        windowChanged(window);
        windowChanged(window, true);
        stop();
        windowChanged(window);
        expect(heard).toHaveLength(2);
        const [first = 0, second = 0] = heard;
        expect(second).toBeGreaterThan(first);
        expect(windowWatched(window.name)).toBe(false);
    });

    test("a window's watchers coming and going are told to who hears them, once each, and a second stop is nothing", () => {
        const name = "browser-feed-watchers";
        const heard: boolean[] = [];
        const unhook = onWindowWatchers(name, () => heard.push(windowWatched(name)));
        const stop = watchWindow(name, () => undefined);
        stop();
        stop();
        unhook();
        watchWindow(name, () => undefined)();
        expect(heard).toEqual([true, false]);
    });

    test("the daemon's own listener hears every change and is nobody watching", () => {
        const window = { name: "browser-feed-heard", seq: 0 };
        const hooked: boolean[] = [];
        const unhook = onWindowWatchers(window.name, () => hooked.push(windowWatched(window.name)));
        let heard = 0;
        const stop = hearWindow(window.name, () => {
            heard += 1;
        });
        windowChanged(window);
        expect(heard).toBe(1);
        expect(windowWatched(window.name)).toBe(false);
        expect(hooked).toEqual([]);
        stop();
        unhook();
        windowChanged(window);
        expect(heard).toBe(1);
    });

    test("a socket gets the window at once, then a burst of changes as one send, never the same seq twice", async () => {
        const window = { name: "browser-feed2", seq: nextSeq() };
        const sent: number[] = [];
        const stop = streamWindow(
            window.name,
            () => ({ seq: window.seq }),
            (copy) => sent.push(copy.seq),
            30,
        );
        try {
            expect(sent).toEqual([window.seq]);
            windowChanged(window);
            windowChanged(window);
            windowChanged(window);
            // Inside the window after the first send: held, then sent once, as it stands then.
            expect(sent).toHaveLength(1);
            const twice = (): boolean => sent.length >= 2;
            for (let waited = 0; waited < 2_000 && !twice(); waited += 10) {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(sent).toHaveLength(2);
            expect(sent.at(-1)).toBe(window.seq);
        } finally {
            stop();
        }
        windowChanged(window);
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(sent).toHaveLength(2);
    });

    test("a window that is gone is not sent", () => {
        const sent: unknown[] = [];
        const stop = streamWindow("browser-feed3", () => undefined, (copy) => sent.push(copy));
        stop();
        expect(sent).toEqual([]);
    });
});
