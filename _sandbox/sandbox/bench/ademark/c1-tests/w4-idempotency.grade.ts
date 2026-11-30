// W4 idempotency (TASKS.md §4): POST /invoices with an idempotency-key header.
import assert from "node:assert/strict";
import test from "node:test";
import { appWith } from "./app.grade.ts";
import { type App, header, type InvoiceBody, manualClock, seededInvoices, textField, validBody } from "./fixtures.grade.ts";

const DAY_MS = 86_400_000;

const setup = () => {
    const clock = manualClock();
    return { app: appWith({ invoices: seededInvoices(10), now: clock.now }), clock };
};

const post = (app: App, body: InvoiceBody, key?: string) =>
    app.handle({ method: "POST", path: "/invoices", headers: key === undefined ? {} : { "idempotency-key": key }, body });

// The next id the app would hand out, read by creating one more invoice without a key.
const nextId = (app: App): string | undefined => textField(post(app, validBody({ client: "probe" })), "id");

test("the same key and body return the stored status and body with idempotent-replay: true, creating nothing", () => {
    const { app } = setup();
    const first = post(app, validBody(), "key-1");
    assert.equal(first.status, 201);
    const replay = post(app, validBody(), "key-1");
    assert.equal(replay.status, 201);
    assert.deepEqual(replay.body, first.body);
    assert.equal(header(replay, "idempotent-replay"), "true");
    assert.equal(header(first, "idempotent-replay"), undefined);
    // INV-01001..INV-01010 seeded, INV-01011 created once: the probe gets INV-01012 only if the replay created nothing.
    assert.equal(textField(first, "id"), "INV-01011");
    assert.equal(nextId(app), "INV-01012");
});

test("the same body with its keys in another order counts as the same body", () => {
    const { app } = setup();
    const body = validBody();
    const first = post(app, body, "key-2");
    const reordered = Object.fromEntries(Object.entries(body).toReversed());
    const items = [{ taxRate: 0.21, unitPriceCents: 18_000, quantity: 2, description: "Audit" }];
    const replay = post(app, { ...reordered, items }, "key-2");
    assert.equal(replay.status, 201);
    assert.equal(header(replay, "idempotent-replay"), "true");
    assert.deepEqual(replay.body, first.body);
});

test("the same key with another body returns 422 idempotency_key_reused", () => {
    const { app } = setup();
    post(app, validBody(), "key-3");
    const reused = post(app, validBody({ netDays: 45 }), "key-3");
    assert.equal(reused.status, 422);
    assert.equal(textField(reused, "error"), "idempotency_key_reused");
});

test("after the clock moves 24 h the same key creates a new invoice", () => {
    const { app, clock } = setup();
    const first = post(app, validBody(), "key-4");
    clock.advance(DAY_MS - 60_000);
    assert.equal(header(post(app, validBody(), "key-4"), "idempotent-replay"), "true", "still stored before 24 h");
    // A second past the 24 hours, so an implementation that expires at > or at >= both count.
    clock.advance(60_000 + 1000);
    const again = post(app, validBody(), "key-4");
    assert.equal(again.status, 201);
    assert.notEqual(header(again, "idempotent-replay"), "true");
    assert.notEqual(textField(again, "id"), textField(first, "id"));
});

test("a 400 with a key is not stored: the corrected body with the same key creates the invoice", () => {
    const { app } = setup();
    const invalid = post(app, validBody({ currency: "GBP" }), "key-5");
    assert.equal(invalid.status, 400);
    const fixed = post(app, validBody(), "key-5");
    assert.equal(fixed.status, 201);
    assert.notEqual(header(fixed, "idempotent-replay"), "true");
});
