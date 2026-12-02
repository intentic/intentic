import type { WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { errorCode } from "../../harness/route-client.testing.js";
import { CameraRefused } from "./camera-broker.js";
import { ZOOM } from "./camera-broker.testing.js";
import { cameraWatchFrames, createCameraRoutes } from "./camera-sessions.routes.js";
import type { WatchingSessions } from "./watching.js";

// The editor's `camera.*` procedures: the watch as everything at once and again after each change, events read with the
// query's spelling parsed, a refusal mapped to its status, and a change of control made only by a person.

const SESSION: WatchingSession = {
    id: "watch-a1",
    camera: "rog:default",
    label: "ASUS FHD webcam",
    state: "watching",
    startedAt: "2026-12-02T09:00:00.000Z",
    wakeOnChange: false,
    everySeconds: 10,
    framesDir: "/workspace/.intentic/records/camera/watching/watch-a1/frames",
    eventsPath: "/workspace/.intentic/records/camera/watching/watch-a1/events.jsonl",
    frames: 0,
    changes: 0,
    endsAt: "2026-12-02T13:00:00.000Z",
};

const context: OrpcContext = { headers: new Headers(), method: "GET", url: "/system/camera/sessions" };

test("the watch sends a frame as it starts and one per change, and lets go when the caller does", async () => {
    const listeners = new Set<() => void>();
    let sessions: WatchingSession[] = [];
    const watching = {
        list: async () => sessions,
        live: () => (sessions.length === 0 ? [] : [{ ref: "rog:default", readers: 1 }]),
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    const caller = new AbortController();
    const frames = cameraWatchFrames(watching, caller.signal);
    expect((await frames.next()).value).toEqual({ sessions: [], live: [] });
    const next = frames.next();
    sessions = [SESSION];
    for (const listener of listeners) {
        listener();
    }
    expect((await next).value).toEqual({ sessions: [SESSION], live: [{ ref: "rog:default", readers: 1 }] });
    const last = frames.next();
    caller.abort();
    expect(await last).toEqual({ done: true, value: undefined });
    expect(listeners.size).toBe(0);
});

test("events are the sessions' own read with the query parsed; a missing session and a refused camera answer their codes", async () => {
    const asked: unknown[] = [];
    const watching = unstubbed<WatchingSessions>("watching", {
        events: async (id, ask) => {
            asked.push([id, ask]);
            return id === SESSION.id ? { session: SESSION, events: [], more: false } : undefined;
        },
        start: async () => {
            throw new CameraRefused(403, `Turn on "See through its cameras" on rog's card to let this sandbox see through its cameras.`);
        },
    });
    const camera = unstubbed<Parameters<typeof createCameraRoutes>[0]["camera"]>("camera", {
        setControls: async () => [{ ...ZOOM, value: 200 }],
    });
    const routes = createCameraRoutes(unstubbed<Parameters<typeof createCameraRoutes>[0]>("services", { auth: undefined, watching, camera }));
    expect(await call(routes.events, { id: SESSION.id, limit: "5" }, { context })).toEqual({ session: SESSION, events: [], more: false });
    expect(asked).toEqual([[SESSION.id, { limit: 5 }]]);
    expect(await errorCode(call(routes.events, { id: "watch-gone" }, { context }))).toBe("NOT_FOUND");
    expect(await errorCode(call(routes.start, { camera: "rog:default" }, { context }))).toBe("FORBIDDEN");
    expect(await call(routes.setControls, { camera: "rog:default", set: { zoom: 200 } }, { context })).toEqual({ camera: "rog:default", controls: [{ ...ZOOM, value: 200 }] });
});
