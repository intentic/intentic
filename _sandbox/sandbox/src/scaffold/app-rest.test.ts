import { pino } from "pino";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { PanelUpstream } from "../panels/panel-upstream.js";
import { appInUse, startAppRest } from "./app-rest.js";

const IDLE = { idleMs: 15 * 60_000 };
type Deps = Parameters<typeof startAppRest>[0];

// A workspace with two listed apps, both running and nobody connected to either unless the test says so.
const workspace = (over: Partial<Deps> = {}) => {
    const up = new Set(["site--landing", "site--docs"]);
    const stopped: string[] = [];
    const started: string[] = [];
    const heard = new Set<(key: string) => void>();
    const run = (key: string): void => {
        up.add(key);
        for (const listener of heard) {
            listener(key);
        }
    };
    const stop = (key: string): void => {
        stopped.push(key);
        up.delete(key);
    };
    const start = async (keys: ReadonlySet<string>): Promise<void> => {
        started.push(...keys);
        keys.forEach(run);
    };
    const rest = startAppRest(
        {
            listed: () => Promise.resolve(["site--landing", "site--docs"]),
            running: (key) => up.has(key),
            inUse: () => Promise.resolve(false),
            stop,
            start,
            subscribeStarted: (listener) => {
                heard.add(listener);
                return () => heard.delete(listener);
            },
            logger: pino({ level: "silent" }),
            ...over,
        },
        IDLE,
    );
    return { rest, up, stopped, started, run, stop, start };
};

const minutes = async (count: number): Promise<void> => {
    for (let i = 0; i < count; i += 1) {
        await advanceTimersByTimeAsync(60 * 1000);
    }
};

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

describe("startAppRest", () => {
    it("rests every listed app once nobody has used it for the whole window, then keeps no timer", async () => {
        const box = workspace();
        await minutes(14);
        expect(box.stopped).toEqual([]);
        await minutes(1);
        expect(box.stopped.toSorted()).toEqual(["site--docs", "site--landing"]);
        // Nothing listed runs, so there is nothing to look at however long it stays that way.
        expect(jest.getTimerCount()).toBe(0);
    });

    it("a visit keeps its own app up, and wakes only that app once it rested", async () => {
        const box = workspace();
        await minutes(10);
        expect(box.rest.visit("site--landing")).toBe(false);
        await minutes(5);
        // The docs app went unvisited for the whole window; the landing page was looked at five minutes ago.
        expect(box.stopped).toEqual(["site--docs"]);
        await minutes(10);
        expect(box.stopped).toEqual(["site--docs", "site--landing"]);
        expect(box.rest.visit("site--docs")).toBe(true);
        await advanceTimersByTimeAsync(0);
        expect(box.started).toEqual(["site--docs"]);
        expect([...box.rest.rested()]).toEqual(["site--landing"]);
    });

    it("an app somebody holds a connection to stays up, and an unreadable connection table rests nothing", async () => {
        const held = workspace({ inUse: (key) => Promise.resolve(key === "site--landing") });
        const unreadable = workspace({ inUse: () => Promise.reject(new Error("unreadable sockets")) });
        await minutes(30);
        expect(held.stopped).toEqual(["site--docs"]);
        expect(unreadable.stopped).toEqual([]);
    });

    it("an app stopped by hand is not one this rested, and a visit leaves it stopped", async () => {
        const box = workspace();
        box.up.delete("site--docs");
        await minutes(15);
        expect(box.stopped).toEqual(["site--landing"]);
        expect(box.rest.visit("site--docs")).toBe(false);
    });

    it("a rested app started by hand is running again: a visit wakes nothing, and it rests after a window of its own", async () => {
        const box = workspace();
        await minutes(20);
        box.run("site--docs");
        expect(box.rest.visit("site--docs")).toBe(false);
        await minutes(14);
        expect(box.stopped).toHaveLength(2);
        await minutes(1);
        expect(box.stopped).toHaveLength(3);
        expect(box.started).toEqual([]);
    });

    it("a visit during shutdown waits for that shutdown before restarting the preview", async () => {
        const stopping = Promise.withResolvers<void>();
        const box = workspace({
            stop: async (key) => {
                await stopping.promise;
                box.stop(key);
            },
        });
        await minutes(15);
        const pass = box.rest.check();
        expect(box.rest.visit("site--landing")).toBe(true);
        await advanceTimersByTimeAsync(0);
        expect(box.started).toEqual([]);
        stopping.resolve();
        await pass;
        expect(box.started).toEqual(["site--landing"]);
        expect(box.up.has("site--landing")).toBe(true);
    });

    it("a failed wake can be retried by the next visitor", async () => {
        let starts = 0;
        const box = workspace({
            start: async (keys) => {
                starts += 1;
                if (starts === 1) {
                    throw new Error("start failed");
                }
                await box.start(keys);
            },
        });
        await minutes(15);
        for (const up of [false, true]) {
            expect(box.rest.visit("site--docs")).toBe(true);
            await advanceTimersByTimeAsync(0);
            expect(box.up.has("site--docs")).toBe(up);
        }
    });
});

// The app was handed 4100. A dev server that ignores it is served by its preview on the port it bound, and a tab holding
// it is connected there; somebody's own server elsewhere in the sandbox says nothing about the app.
test.each<[string, PanelUpstream, number, boolean]>([
    ["its assigned port", { state: "serving", port: 4100, assigned: true }, 4100, true],
    ["the port it bound itself", { state: "serving", port: 3000, assigned: false }, 3000, true],
    [
        "any server of an app that runs several",
        {
            state: "several",
            servers: [
                { port: 5173, dir: "web" },
                { port: 3001, dir: "api" },
            ],
        },
        3001,
        true,
    ],
    ["someone else on its assigned number", { state: "serving", port: 3000, assigned: false }, 4100, false],
    ["a server outside the app", { state: "serving", port: 4100, assigned: true }, 8080, false],
    ["an unavailable scan", { state: "starting", unverified: true }, 8080, true],
    ["nothing the app has bound yet", { state: "starting" }, 8080, false],
])("an app is in use through %s: %j, connected on %d", async (_name, upstream, open, used) => {
    const inUse = appInUse(
        async () => upstream,
        async (targets) => targets.some(({ port }) => port === open),
    );
    expect(await inUse("app")).toBe(used);
});

test("a sandbox checks every running app against one connection sample", async () => {
    const samples: number[][] = [];
    const inUse = appInUse(
        async (key) => ({ state: "serving", assigned: false, port: key === "api" ? 3001 : 3000 }),
        async (targets) => {
            samples.push(targets.map(({ port }) => port));
            return true;
        },
    );
    expect(await inUse()).toBe(false);
    expect(await inUse("web", "api")).toBe(true);
    expect(samples).toEqual([[3000, 3001]]);
});
