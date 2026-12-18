import { pino } from "pino";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { PanelUpstream } from "../panels/panel-upstream.js";
import { appInUse, startAppRest, type AppRestDeps } from "./app-rest.js";

const logger = pino({ level: "silent" });

// A workspace with two listed apps, both running, and a roster whose listeners can be told somebody arrived.
const workspace = (): AppRestDeps & {
    people: number;
    up: Set<string>;
    stopped: string[];
    started: string[][];
    arrive: () => void;
} => {
    const listeners = new Set<() => void>();
    const state = {
        people: 0,
        up: new Set(["site--landing", "site--docs"]),
        stopped: [] as string[],
        started: [] as string[][],
    };
    return Object.assign(state, {
        connected: () => state.people,
        subscribeConnected: (listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        listed: () => Promise.resolve(["site--landing", "site--docs"]),
        running: (key: string) => state.up.has(key),
        stop: (key: string) => {
            state.stopped.push(key);
            state.up.delete(key);
        },
        start: (keys: ReadonlySet<string>) => {
            state.started.push([...keys].toSorted());
            for (const key of keys) {
                state.up.add(key);
            }
            return Promise.resolve();
        },
        logger,
        arrive: () => {
            state.people += 1;
            for (const listener of listeners) {
                listener();
            }
        },
    });
};

const minutes = async (count: number): Promise<void> => {
    for (let i = 0; i < count; i += 1) {
        await advanceTimersByTimeAsync(60 * 1000);
    }
};

describe("startAppRest", () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    it("rests every listed app once nobody has been around for the whole window", async () => {
        const box = workspace();
        const rest = startAppRest(box, { idleMs: 15 * 60_000 });
        await minutes(14);
        expect(box.stopped).toEqual([]);
        await minutes(1);
        expect(box.stopped.toSorted()).toEqual(["site--docs", "site--landing"]);
        // Once: a rested app is not stopped again on every later pass.
        await minutes(5);
        expect(box.stopped).toHaveLength(2);
        rest.dispose();
    });

    it("rests nothing while an editor is connected, and the window starts over when it leaves", async () => {
        const box = workspace();
        box.people = 1;
        const rest = startAppRest(box, { idleMs: 15 * 60_000 });
        await minutes(30);
        expect(box.stopped).toEqual([]);
        box.people = 0;
        await minutes(14);
        expect(box.stopped).toEqual([]);
        await minutes(1);
        expect(box.stopped).toHaveLength(2);
        rest.dispose();
    });

    it("somebody connecting starts every rested app again, as the list's boot would", async () => {
        const box = workspace();
        const rest = startAppRest(box, { idleMs: 15 * 60_000 });
        await minutes(15);
        expect(rest.rested().size).toBe(2);
        box.arrive();
        expect(box.started).toEqual([["site--docs", "site--landing"]]);
        expect(rest.rested().size).toBe(0);
        rest.dispose();
    });

    it("a visit keeps its own app up, and wakes only that app once it rested", async () => {
        const box = workspace();
        const rest = startAppRest(box, { idleMs: 15 * 60_000 });
        await minutes(10);
        expect(rest.visit("site--landing")).toBe(false);
        await minutes(5);
        // The docs app went unvisited for the whole window; the landing page was looked at five minutes ago.
        expect(box.stopped).toEqual(["site--docs"]);
        await minutes(10);
        expect(box.stopped).toEqual(["site--docs", "site--landing"]);
        expect(rest.visit("site--docs")).toBe(true);
        expect(box.started).toEqual([["site--docs"]]);
        expect([...rest.rested()]).toEqual(["site--landing"]);
        rest.dispose();
    });

    it("an app somebody holds a connection to is in use, even with no editor and no fresh visit", async () => {
        const box = workspace();
        const rest = startAppRest({ ...box, inUse: (key) => Promise.resolve(key === "site--landing") }, { idleMs: 15 * 60_000 });
        await minutes(30);
        expect(box.stopped).toEqual(["site--docs"]);
        rest.dispose();
    });

    it("an app nobody runs is never counted as rested", async () => {
        const box = workspace();
        box.up.delete("site--docs");
        const rest = startAppRest(box, { idleMs: 15 * 60_000 });
        await minutes(15);
        expect(box.stopped).toEqual(["site--landing"]);
        box.arrive();
        // Only what this rested comes back: an app stopped by hand stays stopped.
        expect(box.started).toEqual([["site--landing"]]);
        rest.dispose();
    });

    it("consumer lifetimes rest unused previews while an editor stays connected, and wake only on a visit", async () => {
        const box = workspace();
        box.people = 1;
        const rest = startAppRest({ ...box, inUse: async (key) => key === "site--landing" }, { idleMs: 15 * 60_000, consumerOnly: true });
        await minutes(15);
        expect(box.stopped).toEqual(["site--docs"]);
        box.arrive();
        expect(box.started).toEqual([]);
        expect(rest.visit("site--docs")).toBe(true);
        expect(box.started).toEqual([["site--docs"]]);
        rest.dispose();
    });

    it("an unreadable connection table preserves previews", async () => {
        const box = workspace();
        const rest = startAppRest({ ...box, inUse: async () => { throw new Error("unreadable sockets"); } }, { idleMs: 15 * 60_000, consumerOnly: true });
        await minutes(30);
        expect(box.stopped).toEqual([]);
        rest.dispose();
    });

    it("a visit during shutdown waits for that shutdown before restarting the preview", async () => {
        const box = workspace();
        let finishStop = (): void => {};
        const stopping = new Promise<void>((resolve) => { finishStop = resolve; });
        const rest = startAppRest({ ...box, stop: async (key) => { await stopping; box.stop(key); } }, { idleMs: 15 * 60_000, consumerOnly: true });
        await minutes(15);
        expect([...rest.rested()]).toEqual(["site--landing"]);
        const pass = rest.check();
        expect(rest.check()).toBe(pass);
        expect(rest.visit("site--landing")).toBe(true);
        expect(box.started).toEqual([]);
        finishStop();
        await pass;
        expect(box.started).toEqual([["site--landing"]]);
        expect(box.up.has("site--landing")).toBe(true);
        rest.dispose();
    });

    it("a failed wake can be retried by the next visitor", async () => {
        const box = workspace();
        let starts = 0;
        const rest = startAppRest({ ...box, start: async (keys) => {
            starts += 1;
            if (starts === 1) {throw new Error("start failed");}
            await box.start(keys);
        } }, { idleMs: 15 * 60_000, consumerOnly: true });
        await minutes(15);
        expect(rest.visit("site--docs")).toBe(true);
        await advanceTimersByTimeAsync(0);
        expect([...rest.rested()].toSorted()).toEqual(["site--docs", "site--landing"]);
        expect(rest.visit("site--docs")).toBe(true);
        await advanceTimersByTimeAsync(0);
        expect(starts).toBe(2);
        expect(box.up.has("site--docs")).toBe(true);
        rest.dispose();
    });

    it("keeps no timer once every listed app rests, and a start arms the check again", async () => {
        const box = workspace();
        box.up.delete("site--docs");
        const starts = new Set<() => void>();
        let listed = 0;
        const rest = startAppRest(
            {
                ...box,
                listed: () => {
                    listed += 1;
                    return box.listed();
                },
                subscribeStarted: (listener) => {
                    starts.add(listener);
                    return () => starts.delete(listener);
                },
            },
            { idleMs: 15 * 60_000, consumerOnly: true },
        );
        await minutes(15);
        expect(box.up.size).toBe(0);
        // Nothing listed runs, so nothing is read again however long it stays that way.
        const reads = listed;
        await minutes(60);
        expect(listed).toBe(reads);
        expect(jest.getTimerCount()).toBe(0);

        // A listed app started by hand is heard: the next check finds it, unused for the whole window, and rests it.
        box.up.add("site--docs");
        for (const started of starts) {
            started();
        }
        await minutes(1);
        expect(box.stopped.toSorted()).toEqual(["site--docs", "site--landing"]);
        rest.dispose();
    });
});

// Each app's assigned port, what its preview resolves to, and which ports a browser holds open right now.
const sockets = (assigned: Record<string, number>, upstream: Record<string, PanelUpstream>, open: Set<number>) => {
    const asked: number[][] = [];
    const inUse = appInUse({
        assigned: (key) => assigned[key],
        upstreamOf: (key) => Promise.resolve(upstream[key] ?? { state: "stopped" }),
        connected: (ports) => {
            asked.push([...ports]);
            return Promise.resolve(ports.some((port) => open.has(port)));
        },
    });
    return { inUse, asked };
};

describe("appInUse", () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    it("keeps an app that ignores its assigned port up while a tab holds the port its preview serves", async () => {
        const box = workspace();
        // site--landing was handed 4100 but binds 3000 itself; the preview serves 3000 and the tab is connected there.
        const { inUse } = sockets(
            { "site--landing": 4100, "site--docs": 4200 },
            { "site--landing": { state: "serving", port: 3000, assigned: false }, "site--docs": { state: "serving", port: 4200, assigned: true } },
            new Set([3000]),
        );
        const rest = startAppRest({ ...box, inUse }, { idleMs: 15 * 60_000, consumerOnly: true });
        await minutes(30);
        expect(box.stopped).toEqual(["site--docs"]);
        rest.dispose();
    });

    it("counts each package's server of an app that runs several", async () => {
        const { inUse } = sockets(
            { app: 4100 },
            { app: { state: "several", servers: [{ port: 5173, dir: "web" }, { port: 3001, dir: "api" }] } },
            new Set([3001]),
        );
        expect(await inUse("app")).toBe(true);
    });

    it("a connection to a server outside the app keeps nothing up", async () => {
        // Somebody's own server elsewhere in the sandbox has a visitor; the app serves its assigned port, unused.
        const { inUse } = sockets({ app: 4100 }, { app: { state: "serving", port: 4100, assigned: true } }, new Set([8080]));
        expect(await inUse("app")).toBe(false);
    });

    it("asks only the assigned port while somebody is connected to it", async () => {
        const { inUse, asked } = sockets({ app: 4100 }, { app: { state: "serving", port: 4100, assigned: true } }, new Set([4100]));
        expect(await inUse("app")).toBe(true);
        expect(asked).toEqual([[4100]]);
    });

    it("an app still starting, with nothing bound yet, is in use only through its assigned port", async () => {
        const { inUse, asked } = sockets({ app: 4100 }, { app: { state: "starting" } }, new Set());
        expect(await inUse("app")).toBe(false);
        expect(asked).toEqual([[4100]]);
    });
});
