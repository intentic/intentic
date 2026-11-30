// W4 create (TASKS.md §4): POST /invoices without an idempotency key.
import assert from "node:assert/strict";
import test from "node:test";
import { appWith } from "./app.grade.ts";
import { type App, header, type InvoiceBody, seededInvoices, textField, validBody } from "./fixtures.grade.ts";

// The seeded invoices plus one far above them, so "the next id after the highest" is not "count + 1001".
const withGap = () => {
    const invoices = seededInvoices(20);
    invoices.push({ ...invoices[0]!, id: "INV-01500" });
    return invoices;
};

const post = (app: App, body: InvoiceBody) => app.handle({ method: "POST", path: "/invoices", headers: { "content-type": "application/json" }, body });

test("a valid body returns 201, the next id, the location header and status draft by default", () => {
    const app = appWith({ invoices: withGap() });
    const created = post(app, validBody());
    assert.equal(created.status, 201);
    assert.equal(textField(created, "id"), "INV-01501");
    assert.equal(header(created, "location"), "/invoices/INV-01501");
    assert.equal(textField(created, "status"), "draft");
    assert.equal(textField(created, "client"), "Grader Ltd");
    const second = post(app, validBody({ status: "sent" }));
    assert.equal(textField(second, "id"), "INV-01502");
    assert.equal(textField(second, "status"), "sent");
});

test("the new invoice is readable at GET /invoices/:id", () => {
    const app = appWith({ invoices: withGap() });
    post(app, validBody());
    const read = app.handle({ method: "GET", path: "/invoices/INV-01501", headers: {} });
    assert.equal(read.status, 200);
    assert.equal(textField(read, "id"), "INV-01501");
    assert.equal(textField(read, "issued"), "2026-03-01");
    assert.equal(textField(read, "currency"), "EUR");
});

test("each required field, missing or invalid, returns 400 invalid_invoice", () => {
    const item = { description: "Audit", quantity: 1, unitPriceCents: 100, taxRate: 0.1 };
    const bad: readonly [string, InvoiceBody][] = [
        ["client missing", validBody({ client: undefined })],
        ["client empty", validBody({ client: "" })],
        ["client not a string", validBody({ client: 7 })],
        ["issued missing", validBody({ issued: undefined })],
        ["issued malformed", validBody({ issued: "01/03/2026" })],
        ["issued not a date", validBody({ issued: "2026-3-1" })],
        ["netDays missing", validBody({ netDays: undefined })],
        ["netDays negative", validBody({ netDays: -1 })],
        ["netDays fractional", validBody({ netDays: 1.5 })],
        ["currency missing", validBody({ currency: undefined })],
        ["currency unknown", validBody({ currency: "GBP" })],
        ["items missing", validBody({ items: undefined })],
        ["items empty", validBody({ items: [] })],
        ["quantity 0", validBody({ items: [{ ...item, quantity: 0 }] })],
        ["quantity fractional", validBody({ items: [{ ...item, quantity: 1.5 }] })],
        ["unitPriceCents negative", validBody({ items: [{ ...item, unitPriceCents: -1 }] })],
        ["unitPriceCents fractional", validBody({ items: [{ ...item, unitPriceCents: 10.5 }] })],
        ["taxRate above 1", validBody({ items: [{ ...item, taxRate: 1.5 }] })],
        ["taxRate negative", validBody({ items: [{ ...item, taxRate: -0.1 }] })],
    ];
    for (const [name, body] of bad) {
        const app = appWith({ invoices: withGap() });
        // A missing field is one the JSON never carried, not one set to undefined.
        const sent = JSON.parse(JSON.stringify(body));
        const answer = post(app, sent);
        assert.equal(answer.status, 400, name);
        assert.equal(textField(answer, "error"), "invalid_invoice", name);
        assert.notEqual(textField(answer, "message"), undefined, `${name}: message`);
    }
    for (const body of [null, "text", 42, []]) {
        const answer = appWith({ invoices: withGap() }).handle({ method: "POST", path: "/invoices", headers: {}, body });
        assert.equal(answer.status, 400, `body ${JSON.stringify(body)}`);
    }
});

test("PUT and DELETE return 405", () => {
    const app = appWith({ invoices: withGap() });
    for (const method of ["PUT", "DELETE", "PATCH"]) {
        assert.equal(app.handle({ method, path: "/invoices", headers: {}, body: validBody() }).status, 405, method);
        assert.equal(app.handle({ method, path: "/invoices/INV-01001", headers: {} }).status, 405, method);
    }
});
