import { newestWithin } from "./newest-lines.js";

// Which waiting messages a wake is handed when they do not all fit, and what it is told of the rest.

const at = (minute: number): string => `2026-12-29T10:${String(minute).padStart(2, "0")}:00.000Z`;
// A message as the inbox keeps it, its text long enough that only some of a batch fit 1,000 characters.
const line = (minute: number, content = "x".repeat(200)): string =>
    JSON.stringify({ provider: "webchat", type: "message", id: `m${minute}`, channelId: "room", author: { id: "u1", name: "Ann" }, content, timestamp: at(minute) });
const parsed = (payload: string): Record<string, unknown>[] => payload.split("\n").map((kept) => JSON.parse(kept) as Record<string, unknown>);

test("lines that all fit are joined as they came", () => {
    expect(newestWithin([line(1), line(2)], 1_000)).toEqual({ payload: `${line(1)}\n${line(2)}` });
});

test("past the cap the newest are kept whole, the oldest of them saying how many went before it, from when to when", () => {
    const { payload, leftOut } = newestWithin([1, 2, 3, 4, 5].map((minute) => line(minute)), 1_000);
    expect(leftOut).toEqual({ count: 3, first: at(1), last: at(3) });
    expect(payload.length).toBeLessThanOrEqual(1_000);
    const [oldest, ...rest] = parsed(payload);
    expect(oldest).toEqual({ ...JSON.parse(line(4)), earlierMessagesLeftOut: leftOut });
    expect(rest).toEqual([JSON.parse(line(5))]);
});

test("joined again, a batch counts what an earlier joining had left out", () => {
    const first = newestWithin([1, 2, 3, 4, 5].map((minute) => line(minute)), 1_000);
    const { payload, leftOut } = newestWithin([...first.payload.split("\n"), line(6), line(7)], 1_000);
    expect(leftOut).toEqual({ count: 5, first: at(1), last: at(5) });
    expect(parsed(payload).map((event) => event["timestamp"])).toEqual([at(6), at(7)]);
});

test("a newest line too long by itself is cut at its end, what went before it still said", () => {
    const { payload, leftOut } = newestWithin([line(1), line(2, "y".repeat(2_000))], 1_000);
    expect(leftOut).toEqual({ count: 1, first: at(1), last: at(1) });
    expect(payload).toHaveLength(1_000);
    expect(payload).toStartWith(`{"earlierMessagesLeftOut":{"count":1,"first":"${at(1)}","last":"${at(1)}"},"provider"`);
});

test("lines left out that are no message with a time are counted, and given none", () => {
    const { payload, leftOut } = newestWithin(["a".repeat(600), "b".repeat(600), line(3)], 1_000);
    expect(leftOut).toEqual({ count: 2 });
    expect(parsed(payload)).toEqual([{ ...JSON.parse(line(3)), earlierMessagesLeftOut: { count: 2 } }]);
});
