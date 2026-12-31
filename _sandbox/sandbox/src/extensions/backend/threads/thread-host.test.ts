import { NO_DECLARED_REACH } from "@intentic/extension-manifest/permissions";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createThreadHost, HOST_TIMING, type ThreadHost, type UnitStatus, type WantedUnit } from "./thread-host.js";
import type { RoomEnd, RoomOptions } from "./thread-room.js";
import type { ToThread } from "./thread-wire.js";

// What the host decides about a thread that is late, that ended with nobody to name, or that is given other code. The
// threads are stand-ins that do as each test says; what a real one does under a real fault is
// backend-threads.integration.test.ts.

interface FakeRoom {
    readonly options: RoomOptions;
    readonly asked: ToThread[];
    alive: boolean;
    // The number of the only unit whose request it had begun.
    atWork?: number;
    // It ends without being asked to.
    readonly die: (end?: Partial<RoomEnd>) => void;
}

// How a unit's start goes, by its id: it runs, unless said otherwise.
type Starts = Readonly<Record<string, "never" | "fails" | "unstoppable">>;

const hostOf = (starts: Starts = {}, loads = true) => {
    const rooms: FakeRoom[] = [];
    const unable: string[] = [];
    const host = createThreadHost({
        host: { daemonUrl: "", workspaceRoot: "", hostToken: "" },
        dir: "/nowhere",
        changed: () => undefined,
        log: () => undefined,
        out: () => undefined,
        unable: (detail) => unable.push(detail),
        open: (options) => {
            const room: FakeRoom = {
                options,
                asked: [],
                alive: true,
                die: (end) => {
                    room.alive = false;
                    options.over({ memory: false, detail: "its thread ended (1)", ...end });
                },
            };
            rooms.push(room);
            const { said } = options;
            queueMicrotask(() => (loads ? said({ say: "ready" }) : room.die({ detail: "Cannot find module" })));
            return {
                name: options.name,
                shared: options.shared,
                kind: options.kind,
                limitMb: options.limitMb,
                socket: "/nowhere/1.sock",
                worker: undefined,
                inside: () => 0,
                atWork: () => room.atWork ?? 0,
                gone: () => !room.alive,
                send: (message) => {
                    room.asked.push(message);
                    if (message.ask === "stop") {
                        said({ say: "stopped", ids: message.ids });
                    }
                    for (const { id } of message.ask === "start" ? message.units : []) {
                        const how = starts[id];
                        if (how === "fails") {
                            said({ say: "failed", id, detail: "no token" });
                        } else if (how !== "never") {
                            said({ say: "started", id, stoppable: how !== "unstoppable" });
                        }
                    }
                },
                end: async () => {
                    room.alive = false;
                },
                kill: () => {
                    room.alive = false;
                },
            };
        },
    });
    return { host, rooms, unable, alive: () => rooms.filter((room) => room.alive).map((room) => room.options.name) };
};

const backend = (id: string, key = "1", more: Partial<WantedUnit> = {}): WantedUnit => ({
    unit: {
        id,
        kind: "backend",
        backend: { id, dir: `/x/${id}`, server: "server.mjs", bundle: key, stateDir: "", cacheDir: "", daemonToken: "", daemonPermissions: [], declared: NO_DECLARED_REACH, watchKinds: [] },
    },
    key,
    outside: false,
    ...more,
});

const program = (id: string): WantedUnit => ({ unit: { id, kind: "process", program: { extension: id, dir: `/x/${id}`, module: "gateway.js", bundle: "1", env: {} } }, key: "1", outside: false });

const statusOf = (host: ThreadHost, id: string): UnitStatus | undefined => host.statuses().find((status) => status.id === id);

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

test("one that never finishes starting is moved out, tried again on its own, and then switched off, while the rest keep running", async () => {
    const { host, rooms, alive } = hostOf({ stuck: "never" });
    await host.apply([backend("good"), backend("stuck")]);
    expect(statusOf(host, "good")).toMatchObject({ state: "running", runsIn: "pool" });
    await advanceTimersByTimeAsync(HOST_TIMING.startMs + 10);
    expect(statusOf(host, "stuck")).toMatchObject({ state: "starting", runsIn: "thread", movedOut: { why: "it did not finish starting within 15 seconds" } });
    expect(rooms[0]?.asked).toContainEqual({ ask: "abandon", id: "stuck" });
    await advanceTimersByTimeAsync(HOST_TIMING.startMs + 10);
    expect(statusOf(host, "stuck")).toMatchObject({ state: "starting" });
    await advanceTimersByTimeAsync(HOST_TIMING.startMs * 2);
    expect(statusOf(host, "stuck")).toMatchObject({ state: "error", detail: "it did not finish starting within 15 seconds", off: { why: "it did not finish starting within 15 seconds" } });
    // The shared thread was never touched, and nothing is left of the other's.
    expect(alive()).toEqual(["backends"]);
    expect(statusOf(host, "good")).toMatchObject({ state: "running", restarts: 0 });
    expect(host.where("stuck")).toMatchObject({ at: "refused", status: 503 });

    expect(host.startAgain("good")).toBe(false);
    expect(host.startAgain("stuck")).toBe(true);
    await advanceTimersByTimeAsync(0);
    expect(alive()).toEqual(["backends", "alone:stuck"]);
});

test("while the thread still gets others through, a late one is given more time and nobody is blamed", async () => {
    const { host, rooms } = hostOf({ slow: "never", slower: "never" });
    await host.apply([backend("slow"), backend("slower")]);
    await advanceTimersByTimeAsync(HOST_TIMING.startMs - 100);
    rooms[0]?.options.said({ say: "started", id: "slow", stoppable: true });
    await advanceTimersByTimeAsync(200);
    expect(statusOf(host, "slower")).toMatchObject({ state: "starting", runsIn: "pool" });
    rooms[0]?.options.said({ say: "started", id: "slower", stoppable: true });
    await advanceTimersByTimeAsync(HOST_TIMING.startMaxMs);
    expect(host.statuses().map(({ state, runsIn }) => [state, runsIn])).toEqual([["running", "pool"], ["running", "pool"]]);
});

test("a shared thread that ends for want of memory before anybody looked is put down to the one whose request it had begun", async () => {
    const { host, rooms } = hostOf();
    await host.apply([backend("good"), backend("bad")]);
    rooms[0]!.atWork = 2;
    rooms[0]!.die({ memory: true });
    await advanceTimersByTimeAsync(10);
    expect(statusOf(host, "bad")).toMatchObject({ state: "running", runsIn: "thread", movedOut: { why: expect.stringContaining("ran out of memory") } });
    expect(statusOf(host, "good")).toMatchObject({ state: "running", runsIn: "pool" });
    expect(statusOf(host, "good")?.movedOut).toBeUndefined();
});

test("a shared thread that keeps ending with nobody to name is split until one extension is alone with it", async () => {
    const { host, rooms, alive } = hostOf();
    await host.apply(["a", "b", "c", "d"].map((id) => backend(id)));
    const dies = async (id: string): Promise<void> => {
        rooms.filter((room) => room.alive).find((room) => room.asked.some((asked) => asked.ask === "start" && asked.units.some((unit) => unit.id === id)))?.die();
        await advanceTimersByTimeAsync(0);
    };
    await dies("d");
    expect(alive()).toEqual(["backends"]);
    await dies("d");
    expect(alive().toSorted()).toEqual(["backends", "backends/1"]);
    await dies("d");
    expect(alive()).toHaveLength(3);
    await dies("d");
    expect(statusOf(host, "d")).toMatchObject({ state: "running", runsIn: "thread", movedOut: { why: "its thread ended (1)" } });
    for (const id of ["a", "b", "c"]) {
        expect(statusOf(host, id)).toMatchObject({ state: "running", runsIn: "pool" });
        expect(statusOf(host, id)?.movedOut).toBeUndefined();
    }
});

test("new code for one is let into the running thread, and only code that cannot be let go of costs the others a restart", async () => {
    const { host, rooms } = hostOf({ rigid: "unstoppable" });
    await host.apply([backend("a"), backend("b"), backend("rigid")]);
    await host.apply([backend("a"), backend("b", "2"), backend("rigid")]);
    expect(rooms).toHaveLength(1);
    expect(rooms[0]?.asked.map((asked) => (asked.ask === "start" ? asked.units.map(({ id }) => id) : asked))).toEqual([["a", "b", "rigid"], { ask: "stop", ids: ["b"] }, ["b"]]);
    await host.apply([backend("a"), backend("b", "2"), backend("rigid", "2")]);
    expect(rooms.map((room) => room.alive)).toEqual([false, true]);
    expect(host.statuses().every(({ state }) => state === "running")).toBe(true);
});

test("a declared process that cannot start is tried again as a process that ends is, beside the backends and never on their thread", async () => {
    const { host, rooms, alive } = hostOf({ chat: "fails" });
    await host.apply([backend("a"), program("chat"), program("mail")]);
    expect(alive()).toEqual(["backends", "connections"]);
    expect(statusOf(host, "chat")).toMatchObject({ state: "error", detail: "no token", restarts: 1 });
    await advanceTimersByTimeAsync(HOST_TIMING.retryMs * 3);
    expect(statusOf(host, "chat")?.restarts).toBeGreaterThan(1);
    expect(statusOf(host, "chat")?.off).toBeUndefined();
    expect(statusOf(host, "mail")).toMatchObject({ state: "running", restarts: 0 });
    // Native code on a thread: its command runs it from then on, as the daemon's own process.
    rooms[1]?.options.said({ say: "native", id: "mail", file: "/x/mail/voice.node" });
    await advanceTimersByTimeAsync(0);
    expect(statusOf(host, "mail")).toMatchObject({ runsIn: "process", movedOut: { why: "it runs native code (voice.node), which can end every extension at once" } });
    expect(alive()).toEqual(["backends"]);
});

test("one that loads native code only later, on a thread of its own, leaves that thread for a process, and new code gets a thread again", async () => {
    const { host, rooms } = hostOf();
    const kinds = (): unknown[] => rooms.map((room) => [room.options.kind, room.alive]);
    await host.apply([backend("a", "1", { outside: true })]);
    expect(statusOf(host, "a")).toMatchObject({ state: "running", runsIn: "thread" });
    rooms[0]?.options.said({ say: "native", id: "a", file: "/x/a/canvas.node" });
    await advanceTimersByTimeAsync(0);
    expect(statusOf(host, "a")).toMatchObject({ state: "running", runsIn: "process" });
    expect(kinds()).toEqual([["thread", false], ["process", true]]);
    await host.apply([backend("a", "2", { outside: true })]);
    expect(statusOf(host, "a")).toMatchObject({ state: "running", runsIn: "thread" });
    expect(kinds()).toEqual([["thread", false], ["process", false], ["thread", true]]);
});

test("a thread that cannot even load the host's program is the host's own fault, which it says, and nobody is blamed", async () => {
    const { host, rooms, unable } = hostOf({ a: "never" }, false);
    await host.apply([backend("a")]);
    await advanceTimersByTimeAsync(0);
    expect(unable).toEqual(["Cannot find module"]);
    expect(host.able()).toBe(false);
    expect(rooms).toHaveLength(1);
    expect(statusOf(host, "a")?.movedOut).toBeUndefined();
});
