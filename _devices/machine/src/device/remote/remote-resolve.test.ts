import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { RemotedStatus } from "./remoted-files.js";
import { nextResolveAt, RESOLVE_AGAIN_AFTER_MS, resolveWatch, staleUplinks } from "./remote-resolve.js";

/* A down uplink's sandbox resolved again, armed from remoted's status lines: nothing runs while every uplink is up, and
   one timer waits for the resolve owed soonest (2026-12-07; a 5 s timer looked before). */

afterEach(() => jest.useRealTimers());

const NOW = 1_800_000_000_000;

const status = (uplinks: { readonly id: string; readonly state: string; readonly since: number }[]): RemotedStatus => ({
    type: "status",
    version: "1.0.0",
    pid: 1,
    uplinks,
    people: [],
    terminals: 0,
    environments: [],
    monitors: [],
});

test("an uplink is owed a resolve once down that long and not resolved for as long; one up or withdrawn never is", () => {
    const now = status([
        { id: "a", state: "down", since: NOW },
        { id: "b", state: "connecting", since: NOW + 5_000 },
        { id: "c", state: "up", since: NOW - 60_000 },
        { id: "d", state: "withdrawn", since: NOW - 60_000 },
    ]);
    expect(nextResolveAt(now, new Map())).toBe(NOW + RESOLVE_AGAIN_AFTER_MS);
    expect(nextResolveAt(now, new Map([["a", NOW + 20_000]]))).toBe(NOW + 5_000 + RESOLVE_AGAIN_AFTER_MS);
    expect(staleUplinks(now, new Map(), NOW + RESOLVE_AGAIN_AFTER_MS).map((uplink) => uplink.id)).toEqual(["a"]);
    expect(nextResolveAt(status([{ id: "c", state: "up", since: NOW }]), new Map())).toBeUndefined();
    expect(nextResolveAt(undefined, new Map())).toBeUndefined();
});

test("no timer while every uplink is up; a drop is resolved when it is owed, and again only while it stays down", async () => {
    jest.useFakeTimers();
    let clock = NOW;
    let now = status([{ id: "a", state: "up", since: NOW }]);
    const resolvedAt = new Map<string, number>();
    let resolves = 0;
    const watch = resolveWatch({
        status: () => now,
        resolvedAt,
        now: () => clock,
        resolve: async () => {
            resolves += 1;
            resolvedAt.set("a", clock);
            await Promise.resolve();
        },
        log: () => undefined,
    });
    watch.arm();
    expect(jest.getTimerCount()).toBe(0);

    // A status line: the uplink dropped.
    now = status([{ id: "a", state: "down", since: clock }]);
    watch.arm();
    clock += RESOLVE_AGAIN_AFTER_MS - 1;
    await advanceTimersByTimeAsync(RESOLVE_AGAIN_AFTER_MS - 1);
    expect(resolves).toBe(0);
    clock += 1;
    await advanceTimersByTimeAsync(1);
    expect(resolves).toBe(1);
    // Still down: the next resolve is a whole spacing on.
    clock += RESOLVE_AGAIN_AFTER_MS;
    await advanceTimersByTimeAsync(RESOLVE_AGAIN_AFTER_MS);
    expect(resolves).toBe(2);

    // Up again: the next status line leaves nothing armed.
    now = status([{ id: "a", state: "up", since: clock }]);
    watch.arm();
    expect(jest.getTimerCount()).toBe(0);
    clock += 10 * RESOLVE_AGAIN_AFTER_MS;
    await advanceTimersByTimeAsync(10 * RESOLVE_AGAIN_AFTER_MS);
    expect(resolves).toBe(2);
});

test("a resolve that fails is said, and the next is armed as for any other", async () => {
    jest.useFakeTimers();
    let clock = NOW;
    const lines: string[] = [];
    const resolvedAt = new Map<string, number>();
    const watch = resolveWatch({
        status: () => status([{ id: "a", state: "down", since: NOW }]),
        resolvedAt,
        now: () => clock,
        resolve: async () => {
            resolvedAt.set("a", clock);
            await Promise.reject(new Error("no route"));
        },
        log: (line) => void lines.push(line),
    });
    watch.arm();
    clock += RESOLVE_AGAIN_AFTER_MS;
    await advanceTimersByTimeAsync(RESOLVE_AGAIN_AFTER_MS);
    expect(lines).toEqual(["remoted: could not resolve a sandbox again (no route)"]);
    expect(jest.getTimerCount()).toBe(1);
    watch.stop();
    expect(jest.getTimerCount()).toBe(0);
});
