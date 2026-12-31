import { SETTLES, waitFor } from "@intentic/testing/bun";
import { extensionOf, type Outage, outageOf, type RunningHost, serving, startHost } from "./extension-host.testing.js";

// What one extension's fault costs the others, against the real host and real threads. Each has a bystander on the same
// shared thread that is asked the whole time, and how long it was ever kept waiting is held to a bound: the fault's own
// seconds before anybody can tell, and a restart of the thread.

const hosts: RunningHost[] = [];
const hostOf = async (...given: Parameters<typeof startHost>): Promise<RunningHost> => {
    const host = await startHost(...given);
    hosts.push(host);
    return host;
};
afterEach(async () => {
    await Promise.all(hosts.splice(0).map((host) => host.stop()));
});

const reaches = async (host: RunningHost, id: string, state: object): Promise<void> => {
    await waitFor(() => expect(host.statusOf(id)).toMatchObject(state), SETTLES);
};

// How much longer than on an idle machine each of these may take: the suite shares its machine with others.
const SLOW = 4;

const ruined = async (code: string, trigger: string): Promise<{ readonly host: RunningHost; readonly answer: string; readonly outage: Outage }> => {
    const host = await hostOf([await extensionOf("good", serving({})), await extensionOf("bad", serving({ bad: code })), await extensionOf("other", serving({}))]);
    for (const id of ["good", "bad", "other"]) {
        await reaches(host, id, { state: "running", runsIn: "pool" });
    }
    let answer = "";
    const outage = await outageOf(host, "good", async () => {
        answer = await host.get("bad", trigger);
        await reaches(host, "bad", { state: "running", runsIn: "thread" });
    });
    // Its neighbours are back where they were, and it answers from where it is now.
    for (const id of ["good", "other"]) {
        await reaches(host, id, { state: "running", runsIn: "pool" });
    }
    expect(await host.get("bad", "ping")).toBe("pong");
    expect(outage.refused).toEqual([]);
    console.log(`outage of the others: ${String(outage.longestMs)} ms at the longest, ${String(outage.answers)} answers`);
    return { host, answer, outage };
};

test("a stray rejection is its extension's, by its stack or by what started it, and stops nobody; five of them move it out", async () => {
    const host = await hostOf([
        await extensionOf("good", serving({})),
        await extensionOf("bad", serving({ stray: "Promise.reject(new Error('left alone')); return 1", bare: "setTimeout(() => { Promise.reject('no stack'); }, 1); return 1" })),
    ]);
    await reaches(host, "bad", { state: "running" });
    const outage = await outageOf(host, "good", async () => {
        await host.get("bad", "stray");
        await reaches(host, "bad", { runsIn: "pool", strays: { count: 1, message: "left alone" } });
        await host.get("bad", "bare");
        await reaches(host, "bad", { runsIn: "pool", strays: { count: 2, message: "no stack" } });
        for (let more = 0; more < 3; more += 1) {
            await host.get("bad", "stray");
        }
        await reaches(host, "bad", { state: "running", runsIn: "thread", movedOut: { why: expect.stringContaining("5 errors nobody caught") } });
    });
    expect(outage.refused).toEqual([]);
    expect(outage.longestMs).toBeLessThan(1_000 * SLOW);
    expect(host.statusOf("good")).toMatchObject({ state: "running", runsIn: "pool" });
});

test("an activation that never returns is moved out at its deadline, and the others never wait for it", async () => {
    const host = await hostOf([await extensionOf("stuck", "export const activateServer = () => new Promise(() => {});"), await extensionOf("good", serving({}))]);
    await reaches(host, "good", { state: "running" });
    expect(await host.get("good", "ping")).toBe("pong");
    const outage = await outageOf(host, "good", async () => {
        await reaches(host, "stuck", { state: "starting", runsIn: "thread", movedOut: { why: expect.stringContaining("did not finish starting") } });
    });
    expect(outage.refused).toEqual([]);
    expect(outage.longestMs).toBeLessThan(1_000 * SLOW);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("a loop is named and moved out while the others wait a few seconds, once", async () => {
    const { host, answer, outage } = await ruined("for (;;) {}", "bad");
    expect(answer).toContain("503");
    expect(answer).toContain("kept its thread busy");
    expect(host.statusOf("bad")?.movedOut?.why).toContain("kept its thread busy");
    expect(outage.longestMs).toBeLessThan(3_000 * SLOW);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("memory without end is its own thread's, never the process's or the others'", async () => {
    const { host, outage } = await ruined("const held = (globalThis.held = []); for (;;) { held.push(new Array(1000).fill(Math.random())); }", "bad");
    expect(host.child.exitCode).toBeNull();
    expect(host.statusOf("bad")?.movedOut?.why).toMatch(/memory|busy/);
    expect(outage.longestMs).toBeLessThan(4_500 * SLOW);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("a leak that lets the thread turn is found by who holds the memory, before the thread is full", async () => {
    const leak = "globalThis.held = []; setInterval(() => { for (let n = 0; n < 1500; n += 1) { globalThis.held.push(new Array(1000).fill(Math.random())); } }, 25); return 1";
    const { host, outage } = await ruined(leak, "bad");
    expect(host.statusOf("bad")?.movedOut?.why).toContain("memory");
    expect(outage.longestMs).toBeLessThan(4_500 * SLOW);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("process.exit ends the extension's own work and nobody else's", async () => {
    const { host, answer, outage } = await ruined("process.exit(3)", "bad");
    expect(answer).toContain("process.exit was called");
    expect(host.child.exitCode).toBeNull();
    expect(host.statusOf("bad")?.movedOut?.why).toContain("process.exit");
    expect(outage.longestMs).toBeLessThan(1_000 * SLOW);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("a call that stops the thread from outside JavaScript is its caller's, though no debugger can look in", async () => {
    const { host, answer, outage } = await ruined("execFileSync('sleep', ['30'])", "bad");
    expect(answer).toContain("503");
    expect(host.statusOf("bad")?.movedOut?.why).toContain("inside a call that stops the whole thread");
    expect(outage.longestMs).toBeLessThan(4_500 * SLOW);
    // The thread is still inside it, which an ordinary exit would wait for: the host ends all the same, by its own signal.
    await host.stop();
    expect(host.child.signalCode).toBe("SIGKILL");
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("native code that computes without end is told as busy, not as waiting for something", async () => {
    // Some ten seconds of hashing in one call.
    const { host, outage } = await ruined("(await import('node:crypto')).pbkdf2Sync('a', 'b', 20_000_000, 64, 'sha512')", "bad");
    expect(host.statusOf("bad")?.movedOut?.why).toContain("kept its thread busy");
    expect(outage.longestMs).toBeLessThan(5_500 * SLOW);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("native code is refused on a thread and its extension gets a process", async () => {
    const native = "const { createRequire } = await import('node:module'); createRequire(import.meta.url)('/nowhere/addon.node'); return 1";
    const host = await hostOf([await extensionOf("good", serving({})), await extensionOf("bad", serving({ bad: "process.dlopen({ exports: {} }, '/nowhere/addon.node'); return 1", raw: native, pid: "return process.pid" }))]);
    await reaches(host, "bad", { state: "running", runsIn: "pool" });
    expect(await host.get("bad", "bad")).toContain("native code");
    await reaches(host, "bad", { state: "running", runsIn: "process", movedOut: { why: expect.stringContaining("addon.node") } });
    expect(await host.get("bad", "pid")).not.toBe(String(host.child.pid));
    expect(await host.get("good", "ping")).toBe("pong");
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("one whose code came from elsewhere starts on its own; failing there twice switches it off, and the owner starts it again", async () => {
    const bad = await extensionOf("bad", serving({ loop: "for (;;) {}" }));
    const host = await hostOf([await extensionOf("good", serving({})), bad], { outside: ["bad"] });
    await reaches(host, "bad", { state: "running", runsIn: "thread" });
    expect(host.statusOf("bad")?.movedOut).toBeUndefined();
    const outage = await outageOf(host, "good", async () => {
        expect(await host.get("bad", "loop")).toContain("503");
        await reaches(host, "bad", { state: "running" });
        expect(await host.get("bad", "loop")).toContain("503");
        await reaches(host, "bad", { state: "error", off: { why: expect.stringContaining("kept its thread busy") } });
    });
    expect(outage.refused).toEqual([]);
    expect(outage.longestMs).toBeLessThan(1_000 * SLOW);
    expect(await host.get("bad", "ping")).toContain("switched off");
    expect((await host.post("/start-again", { id: "good" })).status).toBe(404);
    expect((await host.post("/start-again", { id: "bad" })).status).toBe(200);
    await reaches(host, "bad", { state: "running" });
    expect(host.statusOf("bad")?.off).toBeUndefined();
    expect(await host.get("bad", "ping")).toBe("pong");
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load

test("a change reaches only the extension it is of; new code goes back to the shared thread, and what was remembered holds until then", async () => {
    const good = await extensionOf("good", serving({ started: "return started" }, "const started = Math.random();"));
    const once = await extensionOf("bad", serving({ version: "return 1" }));
    const placed = { bad: { home: "thread", movedOut: { at: 1, why: "it looped" } } } as const;
    const host = await hostOf([good, once], { placed });
    await reaches(host, "bad", { state: "running", runsIn: "thread", movedOut: { at: 1, why: "it looped" } });
    const started = await host.get("good", "started");
    const again = await extensionOf("bad", serving({ version: "return 2" }), "2");
    expect((await host.post("/reload", { extensions: [good, again], threads: { outside: [], placed: {}, processes: [] } })).status).toBe(200);
    await reaches(host, "bad", { state: "running", runsIn: "pool" });
    expect(await host.get("bad", "version")).toBe("2");
    expect(host.statusOf("bad")?.movedOut).toBeUndefined();
    expect(await host.get("good", "started")).toBe(started);
}, 60_000); // a real host is started, broken and healed, each on the clock of a machine under load
