import { DesktopError } from "../types.js";
import type { DBusScalar, DBusValue } from "./dbus-wire.js";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { LOCK_WAIT_MS, type LockBus, parseStreams, requestPath, screenLocks, streamPoint } from "./portal.js";

/* Where a screenshot pixel lands in the Remote Desktop portal's streams: GNOME reads a stream position in the monitor's
   own pixels, KDE in layout pixels, and a screenshot is in the screen's own. */

const stream = (node: number, x: number, y: number, width: number, height: number) => ({ node, position: { x, y }, size: { width, height } });

test("one monitor at 100% maps a pixel to itself", () => {
    expect(streamPoint({ x: 800, y: 450 }, [stream(44, 0, 0, 1600, 900)], { width: 1600, height: 900 }, "physical")).toEqual({ node: 44, x: 800, y: 450 });
});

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

test("a stream that does not say its size is taken to be the whole screen", () => {
    expect(streamPoint({ x: 10, y: 20 }, [{ node: 3, position: { x: 0, y: 0 }, size: undefined }], { width: 1280, height: 800 }, "logical")).toEqual({ node: 3, x: 10, y: 20 });
});

test("a session sharing no display is refused", () => {
    expect(() => streamPoint({ x: 1, y: 1 }, [], { width: 10, height: 10 }, "logical")).toThrow(/shares no display/);
});

test("Start's streams read into nodes, places and sizes", () => {
    const properties = new Map<DBusScalar, DBusValue>([
        ["position", [0, 0]],
        ["size", [1600, 900]],
        ["source_type", 1],
    ]);
    expect(parseStreams([[44, properties], [45, new Map()], ["junk"]])).toEqual([
        { node: 44, position: { x: 0, y: 0 }, size: { width: 1600, height: 900 } },
        { node: 45, position: { x: 0, y: 0 }, size: undefined },
    ]);
});

test("a request answers on a path built from the caller's bus name", () => {
    expect(requestPath(":1.42", "intentic_9_1")).toBe("/org/freedesktop/portal/desktop/request/1_42/intentic_9_1");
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
