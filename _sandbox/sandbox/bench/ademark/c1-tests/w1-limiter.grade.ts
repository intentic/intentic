// W1 limiter (TASKS.md §4): the token bucket on its own.
import assert from "node:assert/strict";
import test from "node:test";
import { createRateLimiter } from "../src/rate-limiter.ts";
import { manualClock } from "./fixtures.grade.ts";

const limiter = (capacity: number, refillPerSecond: number) => {
    const clock = manualClock();
    return { clock, bucket: createRateLimiter({ capacity, refillPerSecond, now: clock.now }) };
};

test("a new key allows exactly capacity takes at the same instant, then refuses", () => {
    const { bucket } = limiter(5, 1);
    for (let index = 0; index < 5; index += 1) {
        assert.equal(bucket.take("k").allowed, true, `take ${index + 1}`);
    }
    assert.equal(bucket.take("k").allowed, false);
});

test("refill is continuous: after 500 ms at 2 tokens/s one more take is allowed", () => {
    const { bucket, clock } = limiter(3, 2);
    for (let index = 0; index < 3; index += 1) {
        bucket.take("k");
    }
    assert.equal(bucket.take("k").allowed, false);
    clock.advance(500);
    assert.equal(bucket.take("k").allowed, true);
    assert.equal(bucket.take("k").allowed, false);
});

test("tokens never exceed capacity after a long idle time", () => {
    const { bucket, clock } = limiter(4, 10);
    bucket.take("k");
    clock.advance(3_600_000);
    let allowed = 0;
    while (bucket.take("k").allowed && allowed < 100) {
        allowed += 1;
    }
    assert.equal(allowed, 4);
});

test("a refused take removes nothing", () => {
    const { bucket, clock } = limiter(5, 1);
    for (let index = 0; index < 5; index += 1) {
        bucket.take("k");
    }
    clock.advance(2000);
    // Two tokens back: a cost-3 take is refused and must leave both.
    assert.equal(bucket.take("k", 3).allowed, false);
    assert.equal(bucket.take("k", 2).allowed, true);
});

test("remaining is a whole number", () => {
    const { bucket, clock } = limiter(5, 3);
    bucket.take("k");
    clock.advance(170);
    const answer = bucket.take("k");
    assert.ok(Number.isInteger(answer.remaining), `remaining ${answer.remaining}`);
    const refused = limiter(1, 3);
    refused.bucket.take("k");
    refused.clock.advance(100);
    const none = refused.bucket.take("k");
    assert.ok(Number.isInteger(none.remaining), `remaining ${none.remaining}`);
});

test("retryAfterMs is 0 when allowed", () => {
    const { bucket } = limiter(5, 1);
    const answer = bucket.take("k");
    assert.equal(answer.allowed, true);
    assert.equal(answer.retryAfterMs, 0);
});

test("retryAfterMs is exact for cost 1 and for cost > 1", () => {
    const { bucket, clock } = limiter(5, 2);
    for (let index = 0; index < 5; index += 1) {
        bucket.take("k");
    }
    const one = bucket.take("k");
    assert.equal(one.allowed, false);
    assert.ok(Math.abs(one.retryAfterMs - 500) <= 1, `cost 1: ${one.retryAfterMs}`);
    const three = bucket.take("k", 3);
    assert.ok(Math.abs(three.retryAfterMs - 1500) <= 1, `cost 3: ${three.retryAfterMs}`);
    clock.advance(200);
    const later = bucket.take("k");
    assert.ok(Math.abs(later.retryAfterMs - 300) <= 1, `cost 1 after 200 ms: ${later.retryAfterMs}`);
});

test("keys are isolated", () => {
    const { bucket } = limiter(2, 1);
    bucket.take("a");
    bucket.take("a");
    assert.equal(bucket.take("a").allowed, false);
    assert.equal(bucket.take("b").allowed, true);
    assert.equal(bucket.take("b").remaining, 0);
});

test("cost 0, -1, 1.5 or above capacity throws RangeError", () => {
    const { bucket } = limiter(5, 1);
    for (const cost of [0, -1, 1.5, 6]) {
        assert.throws(() => bucket.take("k", cost), RangeError, `cost ${cost}`);
    }
});
