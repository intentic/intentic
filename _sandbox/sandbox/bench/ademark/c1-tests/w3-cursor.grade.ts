// W3 cursor (TASKS.md §4): cursor pagination of GET /invoices and the fixed paginate().
import assert from "node:assert/strict";
import test from "node:test";
import { paginate } from "../src/paginate.ts";
import { appWith } from "./app.grade.ts";
import { type App, listingOf, seededInvoices, textField } from "./fixtures.grade.ts";

// 43, not the arena's 57: ids are positional, so 57 seeded invoices would share every id with a hardcoded default set.
const invoices = seededInvoices(43);
const sortedIds = invoices.map((invoice) => invoice.id).toSorted();

const list = (app: App, query: string) => app.handle({ method: "GET", path: `/invoices${query}`, headers: {} });

const walk = (app: App, limit: number): string[] => {
    const ids: string[] = [];
    let query = `?limit=${limit}`;
    for (let page = 0; page < 200; page += 1) {
        const answer = list(app, query);
        assert.equal(answer.status, 200, `page ${page + 1} with limit ${limit}`);
        const body = listingOf(answer);
        assert.ok(body.ids.length <= limit);
        ids.push(...body.ids);
        if (body.nextCursor === null) {
            return ids;
        }
        query = `?limit=${limit}&cursor=${encodeURIComponent(body.nextCursor)}`;
    }
    assert.fail("nextCursor never became null");
};

test("the default limit is 20", () => {
    const answer = list(appWith({ invoices }), "");
    assert.equal(answer.status, 200);
    const body = listingOf(answer);
    assert.equal(body.ids.length, 20);
    assert.equal(body.limit, "20");
});

test("limits 0, 101, abc and 1.5 return 400 bad_request", () => {
    const app = appWith({ invoices });
    for (const limit of ["0", "101", "abc", "1.5"]) {
        const answer = list(app, `?limit=${limit}`);
        assert.equal(answer.status, 400, `limit ${limit}`);
        assert.equal(textField(answer, "error"), "bad_request", `limit ${limit}`);
    }
});

test("items are sorted by id, keep the summary shape and come from the invoices given", () => {
    const answer = list(appWith({ invoices }), "?limit=100");
    const body = listingOf(answer);
    assert.deepEqual(body.ids, sortedIds);
    assert.deepEqual(body.keys, ["client", "currency", "due", "id", "status", "totalCents"]);
    // textField hands the array back as its JSON text; each summary's client is the given invoice's, not a default's.
    const summaries: { readonly id: string; readonly client: string }[] = JSON.parse(textField(answer, "items") ?? "[]");
    const clients = new Map(invoices.map((invoice) => [invoice.id, invoice.client]));
    for (const summary of summaries) {
        assert.equal(summary.client, clients.get(summary.id), `client of ${summary.id}`);
    }
});

test("walking nextCursor returns every invoice exactly once, for limits 1, 7, 20 and 100", () => {
    for (const limit of [1, 7, 20, 100]) {
        assert.deepEqual(walk(appWith({ invoices }), limit), sortedIds, `limit ${limit}`);
    }
});

test("nextCursor is null on the last page", () => {
    assert.equal(listingOf(list(appWith({ invoices }), "?limit=100")).nextCursor, null);
});

test("a garbage cursor returns 400 bad_cursor", () => {
    const app = appWith({ invoices });
    for (const cursor of ["garbage", "%%%", "eyJub3QiOiJhIGN1cnNvciJ9", "-1"]) {
        const answer = list(app, `?cursor=${encodeURIComponent(cursor)}`);
        assert.equal(answer.status, 400, `cursor ${cursor}`);
        assert.equal(textField(answer, "error"), "bad_cursor", `cursor ${cursor}`);
    }
});

test("page or pageSize return 400 use_cursor", () => {
    const app = appWith({ invoices });
    for (const query of ["?page=2", "?pageSize=10", "?page=1&pageSize=5"]) {
        const answer = list(app, query);
        assert.equal(answer.status, 400, query);
        assert.equal(textField(answer, "error"), "use_cursor", query);
    }
});

test("paginate() returns at most pageSize items, no repeats, and hasNext is false on the last page", () => {
    const all = Array.from({ length: 23 }, (_, index) => index);
    const first = paginate(all, 1, 10);
    const second = paginate(all, 2, 10);
    const last = paginate(all, 3, 10);
    assert.deepEqual(first.items, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(second.items, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    assert.deepEqual(last.items, [20, 21, 22]);
    assert.equal(first.hasNext, true);
    assert.equal(last.hasNext, false);
    assert.equal(paginate([1, 2, 3, 4], 2, 2).hasNext, false);
});
