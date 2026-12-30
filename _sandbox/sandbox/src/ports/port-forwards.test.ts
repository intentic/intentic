import { createPortForwards } from "./port-forwards.js";

// The table is indifferent to what its slots are CALLED: production salts them with the connect token
// (portSlotsFromToken), which would make every expectation below a digest. Eight readable names instead: this
// suite is about allocation order, idempotence and LRU eviction, and the derivation has its own test.
const SLOTS = ["a", "b", "c", "d", "e", "f", "g", "h"];

// Fake timers so LRU timestamps are deterministic (real Date.now can tie within one ms).
beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(0);
});
afterEach(() => {
    jest.useRealTimers();
});
const tick = (): void => {
    jest.setSystemTime(Date.now() + 1000);
};

const httpProbe = jest.fn(async () => "http" as const);

test("forwarding maps ports onto slots in order and is idempotent per port", async () => {
    const forwards = createPortForwards(SLOTS, httpProbe);
    expect(await forwards.forward(3000, "127.0.0.1")).toBe("a");
    tick();
    expect(await forwards.forward(4000, "127.0.0.1")).toBe("b");
    tick();
    expect(await forwards.forward(3000, "127.0.0.1")).toBe("a");
    expect(forwards.slotOf(4000)).toBe("b");
    expect(forwards.targetOf("a")).toEqual({ port: 3000, host: "127.0.0.1", scheme: "http" });
});

test("the probe's scheme lands on the slot: an https dev server is dialed as https", async () => {
    const forwards = createPortForwards(SLOTS, async () => "https");
    const slot = await forwards.forward(47145, "::1");
    expect(forwards.targetOf(slot)).toEqual({ port: 47145, host: "::1", scheme: "https" });
});

test("a full table evicts the least-recently-used slot, and proxy traffic counts as use", async () => {
    const forwards = createPortForwards(SLOTS, httpProbe);
    for (const [index] of SLOTS.entries()) {
        await forwards.forward(3000 + index, "127.0.0.1");
        tick();
    }
    // Touch slot "a" (port 3000) through the proxy resolver; "b" becomes the LRU.
    forwards.targetOf("a");
    tick();
    expect(await forwards.forward(9999, "127.0.0.1")).toBe("b");
    expect(forwards.slotOf(3001)).toBeUndefined();
    expect(forwards.targetOf("a")).toEqual({ port: 3000, host: "127.0.0.1", scheme: "http" });
});

test("unforward frees the slot for the next forward", async () => {
    const forwards = createPortForwards(SLOTS, httpProbe);
    await forwards.forward(3000, "127.0.0.1");
    forwards.unforward(3000);
    expect(forwards.slotOf(3000)).toBeUndefined();
    expect(forwards.targetOf("a")).toBeUndefined();
    tick();
    expect(await forwards.forward(4000, "127.0.0.1")).toBe("a");
});

test("a runner's port takes a slot of the same table, apart from this sandbox's port of the same number", async () => {
    const probe = jest.fn(async () => "http" as const);
    const forwards = createPortForwards(SLOTS, probe);
    expect(await forwards.forward(5173, "127.0.0.1")).toBe("a");
    tick();
    expect(forwards.forwardRunner("r1", 5173)).toBe("b");
    tick();
    expect(forwards.forwardRunner("r2", 5173)).toBe("c");
    // Idempotent per runner and port, and never probed: the port is the runner's.
    expect(forwards.forwardRunner("r1", 5173)).toBe("b");
    expect(forwards.slotOf(5173)).toBe("a");
    expect(forwards.slotOfRunner("r1", 5173)).toBe("b");
    expect(forwards.targetOf("b")).toEqual({ port: 5173, host: "127.0.0.1", scheme: "http", runner: "r1" });
    expect(forwards.targetOf("a")).toEqual({ port: 5173, host: "127.0.0.1", scheme: "http" });
    expect(probe).toHaveBeenCalledTimes(1);
    // A local forward of the same number keeps its own slot; unforwarding the runner's frees only its.
    expect(await forwards.forward(5173, "127.0.0.1")).toBe("a");
    forwards.unforwardRunner("r1", 5173);
    expect(forwards.targetOf("b")).toBeUndefined();
    expect(forwards.targetOf("c")).toMatchObject({ runner: "r2" });
});

test("a superseded probe can neither return a reused slot nor change the new scheme", async () => {
    const slow = Promise.withResolvers<"https">();
    const forwards = createPortForwards(["a"], async (_, host) => (host === "::1" ? slow.promise : "http"));
    const old = forwards.forward(8100, "::1");
    forwards.forwardRunner("r1", 8200);
    const local = forwards.forward(8300, "::1");
    await forwards.forward(8300, "127.0.0.1");
    slow.resolve("https");
    await expect(old).rejects.toThrow("reassigned");
    await expect(local).rejects.toThrow("reassigned");
    expect(forwards.targetOf("a")?.scheme).toBe("http");
});
test("validation only retires the assignment it checked", async () => {
    const forwards = createPortForwards(["a"], httpProbe);
    await forwards.forward(3000, "::1", { socket: "first" });
    const checking = forwards.resolve("a", async () => "refused");
    forwards.forwardRunner("r1", 3000, { socket: "second" });
    expect(await checking).toBeUndefined();
    expect(forwards.targetOf("a")?.runner).toBe("r1");
    expect(await forwards.resolve("a", async () => ({ socket: "first", host: "127.0.0.1" }))).toBeUndefined();
    expect(forwards.slotOfRunner("r1", 3000)).toBeUndefined();
});

test("a successful validation cannot cross release and reclaim of the same endpoint", async () => {
    const forwards = createPortForwards(["a"], httpProbe);
    await forwards.forward(3000, "::1", { socket: "first" });
    const slow = Promise.withResolvers<{ socket: string; host: "::1" }>();
    const pending = forwards.resolve("a", () => slow.promise);
    forwards.unforward(3000);
    await forwards.forward(3000, "::1", { socket: "first" });
    slow.resolve({ socket: "first", host: "::1" });
    expect(await pending).toBeUndefined();
    expect(forwards.slotOf(3000, { socket: "first" })).toBe("a");
});

test("a server's restart keeps its address, another program on its port ends it", async () => {
    const forwards = createPortForwards(["a"], httpProbe);
    const target = { port: 3000, host: "127.0.0.1" as const, scheme: "http" as const };
    await forwards.forward(3000, "127.0.0.1", { socket: "first", marks: ["vite", "terminal"] });
    // Between two runs nothing listens: the slot waits, and the page says nothing answers.
    expect(await forwards.resolve("a", async () => "absent")).toEqual(target);
    expect(forwards.slotOf(3000, { socket: "second", marks: ["vite", "terminal"] })).toBe("a");
    // Back up, now on the other loopback address.
    expect(await forwards.resolve("a", async () => ({ socket: "second", marks: ["vite", "terminal"], host: "::1" }))).toEqual({ ...target, host: "::1" });
    expect(forwards.slotOf(3000, { socket: "second" })).toBe("a");
    expect(forwards.slotOf(3000, { socket: "third", marks: ["postgres"] })).toBeUndefined();
    expect(await forwards.resolve("a", async () => ({ socket: "third", marks: ["postgres"], host: "127.0.0.1" }))).toBeUndefined();
    expect(forwards.slotOf(3000)).toBeUndefined();
    // One procfs cannot name is known by its socket alone.
    await forwards.forward(3000, "127.0.0.1", { socket: "fourth" });
    expect(await forwards.resolve("a", async () => ({ socket: "fifth", host: "127.0.0.1" }))).toBeUndefined();
    expect(forwards.slotOf(3000)).toBeUndefined();
});

test("two asks for one listener share a probe, and asking again never interrupts who is viewing it", async () => {
    const probes = [Promise.withResolvers<"http" | "https">(), Promise.withResolvers<"http" | "https">()];
    const probe = jest.fn(() => probes[probe.mock.calls.length - 1]!.promise);
    const forwards = createPortForwards(SLOTS, probe);
    const listener = { socket: "live" };
    const both = Promise.all([forwards.forward(3000, "127.0.0.1", listener), forwards.forward(3000, "127.0.0.1", listener)]);
    expect(forwards.targetOf("a")).toBeUndefined();
    probes[0]!.resolve("http");
    expect(await both).toEqual(["a", "a"]);
    expect(probe).toHaveBeenCalledTimes(1);
    const looking = forwards.resolve("a", async () => ({ ...listener, host: "127.0.0.1" }));
    const again = forwards.forward(3000, "127.0.0.1", listener);
    expect((await looking)?.scheme).toBe("http");
    probes[1]!.resolve("https");
    expect(await again).toBe("a");
    expect(forwards.targetOf("a")?.scheme).toBe("https");
});
