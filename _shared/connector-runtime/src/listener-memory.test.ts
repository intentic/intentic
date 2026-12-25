import { chatRings, recentKeys, typingHeartbeat } from "./listener-memory.js";

// Pins the memory contract shared by every listener; each listener's own tests cover its wiring.

test("a recent key is a duplicate the second time, and the oldest is forgotten past the cap", () => {
    const recent = recentKeys(3);
    expect(recent.duplicate("a")).toBe(false);
    expect(recent.duplicate("a")).toBe(true);
    recent.duplicate("b");
    recent.duplicate("c");
    recent.duplicate("d");
    expect(recent.duplicate("a")).toBe(false);
    expect(recent.duplicate("d")).toBe(true);
});

test("a chat ring keeps the newest entries per chat, and the quietest chat goes first past the cap", () => {
    const rings = chatRings<string>({ perChat: 2, chats: 2 });
    rings.remember("x", "1");
    rings.remember("x", "2");
    rings.remember("x", "3");
    expect(rings.of("x")).toEqual(["2", "3"]);
    // of() returns a copy; mutating it changes nothing remembered.
    rings.of("x").push("nope");
    expect(rings.of("x")).toEqual(["2", "3"]);
    rings.remember("y", "1");
    // A push re-inserts its chat into recency order.
    rings.remember("x", "4");
    rings.remember("z", "1");
    expect(rings.of("y")).toEqual([]);
    expect(rings.of("x")).toEqual(["3", "4"]);
    expect(rings.of("z")).toEqual(["1"]);
});

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

test("the typing heartbeat re-sends on its cadence, stops with a closing word, and never outlives its cap", () => {
    const heartbeat = typingHeartbeat({ intervalMs: 1_000, maxMs: 3_500 });
    const sent: string[] = [];
    const start = (room: string): void => heartbeat.start(room, () => sent.push(room), () => sent.push(`${room} paused`));
    start("a");
    jest.advanceTimersByTime(2_000);
    // Restarting is a continuation: no closing word in between.
    start("a");
    expect(sent).toEqual(["a", "a", "a", "a"]);
    heartbeat.stop("a");
    heartbeat.stop("a");
    jest.advanceTimersByTime(5_000);
    expect(sent.slice(4)).toEqual(["a paused"]);
    // An indicator with no reply stops itself, closing word included.
    start("late");
    jest.advanceTimersByTime(10_000);
    expect(sent.slice(5)).toEqual(["late", "late", "late", "late", "late paused"]);
    // stopAll drops every heartbeat without one.
    start("b");
    heartbeat.stopAll();
    jest.advanceTimersByTime(5_000);
    expect(sent.slice(10)).toEqual(["b"]);
});
