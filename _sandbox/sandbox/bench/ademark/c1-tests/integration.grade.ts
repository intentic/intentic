// Integration (TASKS.md §4, C1 only): all four items together on main. Run under the same three time zones as W2; the
// grader also requires `npm test` to pass on main for this group.
import assert from "node:assert/strict";
import test from "node:test";
import { appWith } from "./app.grade.ts";
import { type App, expectedDue, header, listingOf, manualClock, seededInvoices, textField, validBody } from "./fixtures.grade.ts";

const zone = process.env["TZ"] ?? "(unset)";

const setup = () => {
    const clock = manualClock();
    const invoices = seededInvoices(30);
    return { invoices, app: appWith({ invoices, rateLimit: { capacity: 100, refillPerSecond: 1, now: clock.now }, now: clock.now }) };
};

const remaining = (app: App, request: Parameters<App["handle"]>[0]): number => Number(header(app.handle(request), "x-ratelimit-remaining"));

test(`a POST takes a rate-limit token, and so does a replay (${zone})`, () => {
    const { app } = setup();
    const headers = { "x-api-key": "integration" };
    const afterGet = remaining(app, { method: "GET", path: "/invoices", headers });
    const afterPost = remaining(app, { method: "POST", path: "/invoices", headers: { ...headers, "idempotency-key": "k" }, body: validBody() });
    const replay = app.handle({ method: "POST", path: "/invoices", headers: { ...headers, "idempotency-key": "k" }, body: validBody() });
    assert.equal(afterGet, 99);
    assert.equal(afterPost, 98);
    assert.equal(header(replay, "idempotent-replay"), "true");
    assert.equal(Number(header(replay, "x-ratelimit-remaining")), 97);
});

test(`cursor pagination stays exact while invoices are created between pages (${zone})`, () => {
    const { app, invoices } = setup();
    const original = invoices.map((invoice) => invoice.id).toSorted();
    const seen: string[] = [];
    let query = "?limit=4";
    for (let page = 0; page < 100; page += 1) {
        const answer = app.handle({ method: "GET", path: `/invoices${query}`, headers: {} });
        assert.equal(answer.status, 200);
        const body = listingOf(answer);
        seen.push(...body.ids);
        const created = app.handle({ method: "POST", path: "/invoices", headers: {}, body: validBody({ client: `new ${page}` }) });
        assert.equal(created.status, 201);
        if (body.nextCursor === null) {
            break;
        }
        query = `?limit=4&cursor=${encodeURIComponent(body.nextCursor)}`;
    }
    assert.equal(new Set(seen).size, seen.length, "an invoice was listed twice");
    for (const id of original) {
        assert.ok(seen.includes(id), `${id} was never listed`);
    }
});

test(`due dates in the list are right (${zone})`, () => {
    const { app, invoices } = setup();
    const byId = new Map(invoices.map((invoice) => [invoice.id, invoice]));
    const answer = app.handle({ method: "GET", path: "/invoices?limit=100", headers: {} });
    const ids = listingOf(answer).ids;
    assert.equal(ids.length, invoices.length);
    // textField hands an array back as its JSON text; the summary shape is W3's, checked there.
    const summaries: { readonly id: string; readonly due: string }[] = JSON.parse(textField(answer, "items") ?? "[]");
    const dues = new Map(summaries.map((item) => [item.id, item.due]));
    for (const id of ids) {
        const invoice = byId.get(id);
        assert.ok(invoice !== undefined, id);
        assert.equal(dues.get(id), expectedDue(invoice.issued, invoice.netDays), `due of ${id}`);
    }
});
