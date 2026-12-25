import { expired, lostBy, verdictOf } from "./outbox-rules.js";

// The outbox's retry rules: what one attempt's answer comes to, and the week after which a send is let go.

const NOW = Date.parse("2026-11-27T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const verdict = (attempt: Parameters<typeof verdictOf>[0], attempts = 1, firstAt = NOW) => verdictOf(attempt, attempts, firstAt, NOW);

test("200 and 202 deliver; a refusal in words ends it at once; no answer, 401, 404, 429 and 5xx are tried again", () => {
    const kinds = (statuses: number[]) => statuses.map((status) => verdict({ status }).kind);
    expect(new Set(kinds([200, 202]))).toEqual(new Set(["delivered"]));
    expect(new Set(kinds([400, 403, 409, 413, 422]))).toEqual(new Set(["refused"]));
    expect(new Set(kinds([0, 401, 404, 429, 500, 503]))).toEqual(new Set(["retry"]));
    expect(verdict({ status: 403, error: "not granted", code: "grant" })).toEqual({ kind: "refused", reason: "not granted (grant)" });
});

test("a retry waits the far side's Retry-After, at most a day, else a backoff from 30 seconds to 30 minutes", () => {
    const waits = (attempt: Parameters<typeof verdictOf>[0], attempts = 1) => {
        const answer = verdict(attempt, attempts);
        return answer.kind === "retry" ? answer.at - NOW : undefined;
    };
    expect([1, 2, 3, 6, 7, 20].map((attempts) => waits({ status: 503 }, attempts))).toEqual([30_000, 60_000, 120_000, 960_000, 1_800_000, 1_800_000]);
    expect(waits({ status: 503, retryAfter: "15" }, 6)).toBe(15_000);
    expect(waits({ status: 503, retryAfter: "999999" })).toBe(DAY);
    expect(waits({ status: 503, retryAfter: "soon" })).toBe(30_000);
});

test("a retry that would fall past the week is let go instead, saying why it waited", () => {
    expect(verdict({ status: 503 }, 9, NOW - WEEK + 10_000)).toEqual({ kind: "refused", reason: "not taken within a week: it answered 503" });
    expect(verdict({ status: 503 }, 9, NOW - WEEK + 1_800_000).kind).toBe("retry");
    expect([expired(NOW - WEEK, NOW), expired(NOW - WEEK - 1, NOW)]).toEqual([false, true]);
});

test("a contact is looked for once another sandbox answers in its place, or nothing of this protocol answered twice", () => {
    const elsewhere = { status: 409, error: "this sandbox does not hold the key", code: "recipient" };
    expect([verdict(elsewhere).kind, lostBy(elsewhere, 1)]).toEqual(["retry", "not-it"]);
    expect([0, 404, 502].map((status) => [lostBy({ status }, 1), lostBy({ status }, 2)])).toEqual([[undefined, "silent"], [undefined, "silent"], [undefined, "silent"]]);
    // One that answered in words is there.
    expect([lostBy({ status: 503, code: "unready" }, 5), lostBy({ status: 403, code: "not_contact" }, 5)]).toEqual([undefined, undefined]);
});
