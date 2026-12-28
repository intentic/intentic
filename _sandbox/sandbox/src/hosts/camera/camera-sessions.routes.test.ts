import type { WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { errorCode } from "../../harness/route-client.testing.js";
import { CameraRefused } from "./camera-broker.js";
import { ZOOM } from "./camera-broker.testing.js";
import { createCameraRoutes } from "./camera-sessions.routes.js";
import type { WatchingSessions } from "./watching.js";
import { toolActor } from "../../auth/actor.js";

// The editor's `camera.*` procedures: events read with the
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

const context: OrpcContext = { headers: new Headers(), method: "GET", url: "/system/camera/sessions", actor: toolActor("loopback") };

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
    const services = { auth: undefined, watching, camera };
    const routes = createCameraRoutes(unstubbed<Parameters<typeof createCameraRoutes>[0]>("services", services));
    expect(await call(routes.events, { id: SESSION.id, limit: "5" }, { context })).toEqual({ session: SESSION, events: [], more: false });
    expect(asked).toEqual([[SESSION.id, { limit: 5 }]]);
    expect(await errorCode(call(routes.events, { id: "watch-gone" }, { context }))).toBe("NOT_FOUND");
    expect(await errorCode(call(routes.start, { camera: "rog:default" }, { context }))).toBe("FORBIDDEN");
    expect(await call(routes.setControls, { camera: "rog:default", set: { zoom: 200 } }, { context })).toEqual({ camera: "rog:default", controls: [{ ...ZOOM, value: 200 }] });
    // With auth on, a caller with no person behind it (an agent's or a program's credential) changes nothing.
    const authed = createCameraRoutes(unstubbed<Parameters<typeof createCameraRoutes>[0]>("services", { ...services, auth: unstubbed("auth", {}) }));
    expect(await errorCode(call(authed.setControls, { camera: "rog:default", set: { zoom: 200 } }, { context }))).toBe("FORBIDDEN");
    expect(await errorCode(call(authed.start, { camera: "rog:default" }, { context }))).toBe("FORBIDDEN");
});
