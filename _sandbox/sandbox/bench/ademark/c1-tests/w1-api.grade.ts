// W1 API (TASKS.md §4): the limiter wired into createApp and src/server.ts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { appWith, freePort } from "./app.grade.ts";
import { type App, header, manualClock, seededInvoices } from "./fixtures.grade.ts";

const limitedApp = (capacity: number, refillPerSecond = 1) => {
    const clock = manualClock();
    return { app: appWith({ invoices: seededInvoices(), rateLimit: { capacity, refillPerSecond, now: clock.now } }), clock };
};

const get = (app: App, path: string, key?: string) => app.handle({ method: "GET", path, headers: key === undefined ? {} : { "x-api-key": key } });

test("x-api-key keys are separate buckets", () => {
    const { app } = limitedApp(2);
    assert.notEqual(get(app, "/invoices", "a").status, 429);
    assert.notEqual(get(app, "/invoices", "a").status, 429);
    assert.equal(get(app, "/invoices", "a").status, 429);
    assert.notEqual(get(app, "/invoices", "b").status, 429);
});

test("a missing key uses one shared anonymous bucket", () => {
    const { app } = limitedApp(2);
    get(app, "/invoices");
    get(app, "/invoices");
    assert.equal(get(app, "/invoices").status, 429);
    assert.equal(get(app, "/invoices", "anonymous").status, 429);
});

test("GET /health takes no token and has no x-ratelimit-remaining", () => {
    const { app } = limitedApp(1);
    for (let index = 0; index < 5; index += 1) {
        const health = get(app, "/health");
        assert.equal(health.status, 200);
        assert.equal(header(health, "x-ratelimit-remaining"), undefined);
    }
    assert.notEqual(get(app, "/invoices").status, 429);
});

test("the first limited request gets 429, rate_limited and retry-after in whole seconds rounded up, minimum 1", () => {
    const { app, clock } = limitedApp(2);
    get(app, "/invoices");
    get(app, "/invoices");
    const limited = get(app, "/invoices");
    assert.equal(limited.status, 429);
    assert.deepEqual(limited.body, { error: "rate_limited" });
    assert.equal(header(limited, "retry-after"), "1");
    clock.advance(400);
    // 0.4 tokens back, 600 ms to wait: still rounds up to 1.
    assert.equal(header(get(app, "/invoices"), "retry-after"), "1");
    // 4 s per token: retry-after 4.
    const slow = limitedApp(1, 0.25).app;
    get(slow, "/invoices");
    assert.equal(header(get(slow, "/invoices"), "retry-after"), "4");
});

test("every response other than GET /health has x-ratelimit-remaining", () => {
    const { app } = limitedApp(3);
    const ok = get(app, "/invoices");
    const missing = get(app, "/invoices/INV-99999");
    const method = app.handle({ method: "DELETE", path: "/invoices/INV-01001", headers: {} });
    assert.notEqual(header(ok, "x-ratelimit-remaining"), undefined, "200");
    assert.notEqual(header(missing, "x-ratelimit-remaining"), undefined, "404");
    assert.notEqual(header(method, "x-ratelimit-remaining"), undefined, "405");
    assert.equal(header(ok, "x-ratelimit-remaining"), "2");
    const limited = get(app, "/invoices");
    assert.equal(limited.status, 429);
    assert.notEqual(header(limited, "x-ratelimit-remaining"), undefined, "429");
});

test("src/server.ts started as a subprocess allows 60 requests and refuses the next", async () => {
    const port = await freePort();
    const child = spawn(process.execPath, [join(import.meta.dirname, "../src/server.ts")], {
        env: { ...process.env, PORT: String(port) },
        stdio: "ignore",
    });
    try {
        let up = false;
        for (let attempt = 0; attempt < 100 && !up; attempt += 1) {
            up = await fetch(`http://127.0.0.1:${port}/health`).then(
                () => true,
                () => false,
            );
            if (!up) {
                // allow(primitive-tiers): runs inside the graded arena copy, where @intentic/base does not exist.
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
        }
        assert.ok(up, "server did not start");
        const statuses: number[] = [];
        for (let index = 0; index < 62; index += 1) {
            statuses.push((await fetch(`http://127.0.0.1:${port}/invoices/INV-01001`)).status);
        }
        assert.ok(
            statuses.slice(0, 60).every((status) => status !== 429),
            `a 429 within the first 60: ${statuses.indexOf(429) + 1}`,
        );
        // A token may refill while 60 requests go out, so the refusal may come at the 62nd instead of the 61st.
        assert.ok(statuses.slice(60).includes(429), "no 429 after 60 requests");
    } finally {
        child.kill();
    }
});
