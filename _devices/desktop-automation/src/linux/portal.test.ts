import { DesktopError } from "../types.js";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { LOCK_WAIT_MS, type LockBus, screenLocks, streamPoint } from "./portal.js";

/* Where a screenshot pixel lands in the Remote Desktop portal's streams: GNOME reads a stream position in the monitor's
   own pixels, KDE in layout pixels, and a screenshot is in the screen's own. */

const stream = (node: number, x: number, y: number, width: number, height: number) => ({ node, position: { x, y }, size: { width, height } });

test("at 200%, GNOME wants the monitor's own pixels and KDE the layout's", () => {
    const streams = [stream(7, 0, 0, 1920, 1080)];
    const screen = { width: 3840, height: 2160 };
    expect(streamPoint({ x: 3000, y: 1000 }, streams, screen, "physical")).toEqual({ node: 7, x: 3000, y: 1000 });
    expect(streamPoint({ x: 3000, y: 1000 }, streams, screen, "logical")).toEqual({ node: 7, x: 1500, y: 500 });
});

test("two monitors side by side: the point goes to the stream it falls in, from that stream's corner", () => {
    const streams = [stream(1, 0, 0, 1920, 1080), stream(2, 1920, 0, 2560, 1440)];
    expect(streamPoint({ x: 2000, y: 100 }, streams, { width: 4480, height: 1440 }, "logical")).toEqual({ node: 2, x: 80, y: 100 });
});

test("a display left unshared does not make the shared one read as scaled", () => {
    // Two 1920×1080 monitors, the person shared only the left one: the screenshot is twice as wide as what was shared.
    expect(streamPoint({ x: 100, y: 100 }, [stream(1, 0, 0, 1920, 1080)], { width: 3840, height: 1080 }, "physical")).toEqual({ node: 1, x: 100, y: 100 });
    expect(() => streamPoint({ x: 2500, y: 100 }, [stream(1, 0, 0, 1920, 1080)], { width: 3840, height: 1080 }, "physical")).toThrow(DesktopError);
});

test("a session sharing no display is refused", () => {
    expect(() => streamPoint({ x: 1, y: 1 }, [], { width: 10, height: 10 }, "logical")).toThrow(/shares no display/);
});

/* (2026-12-07) Whether a session's end was the screen locking: heard as the saver's ActiveChanged signal within a
   moment, or read off GetActive when it had already locked, rather than asked six times 250 ms apart. */
describe("the lock after a session ends", () => {
    afterEach(() => jest.useRealTimers());

    const fakeBus = (activeNow: boolean) => {
        const handlers = new Set<Parameters<LockBus["subscribe"]>[1]>();
        const closers: (() => void)[] = [];
        let asked = 0;
        const bus: LockBus = {
            closed: false,
            call: async () => {
                asked += 1;
                return await Promise.resolve([activeNow]);
            },
            subscribe: async (_match, handler) => {
                handlers.add(handler);
                return await Promise.resolve(() => void handlers.delete(handler));
            },
            onClose: (handler) => void closers.push(() => handler(new Error("gone"))),
        };
        const signal = (active: boolean): void => {
            for (const handler of handlers) {
                handler([active], { type: 4, flags: 0, serial: 0, signature: "b", body: [active] });
            }
        };
        return { bus, signal, close: () => closers.forEach((close) => close()), handlers, asked: () => asked };
    };

    test("a lock signalled just after the end is the lock, and nothing is asked again", async () => {
        jest.useFakeTimers();
        const fake = fakeBus(false);
        const locks = screenLocks(fake.bus);
        await advanceTimersByTimeAsync(300);
        fake.signal(true);
        expect(await locks).toBe(true);
        expect(fake.asked()).toBe(2);
        expect(fake.handlers.size).toBe(0);
    });

    test("a screen already locked answers at once", async () => {
        expect(await screenLocks(fakeBus(true).bus)).toBe(true);
    });

    test("no lock within the moment is the person's own answer; an unlock signal is not a lock", async () => {
        jest.useFakeTimers();
        const fake = fakeBus(false);
        const locks = screenLocks(fake.bus);
        await advanceTimersByTimeAsync(10);
        fake.signal(false);
        await advanceTimersByTimeAsync(LOCK_WAIT_MS);
        expect(await locks).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    });

    test("the bus going away (a logout) counts as the lock", async () => {
        jest.useFakeTimers();
        const fake = fakeBus(false);
        const locks = screenLocks(fake.bus);
        await advanceTimersByTimeAsync(10);
        fake.close();
        expect(await locks).toBe(true);
    });
});
