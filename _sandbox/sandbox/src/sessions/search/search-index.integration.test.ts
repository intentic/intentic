import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openSearchIndex } from "./search-index.js";
import { forgetSql, matchSql } from "./search-store.js";

// A line read back for each one the index names is what made a common word take seconds: the index is asked for the phrase
// itself (`M`), and what it names is looked up in the narrow table alone. A forget goes by the lines kept for the source.
test("a search is planned through the index and reads no text, and a forget goes by the lines of its source", async () => {
    const dir = mkdtempSync(join(tmpdir(), "said-plan-"));
    try {
        const index = openSearchIndex(dir);
        await index.put("c1", "conversation", "1", [{ text: "fix the login redirect", speaker: "user" }]);
        await index.close();
        const db = new DatabaseSync(join(dir, "said.db"));
        const plan = (sql: string, ...args: (string | number)[]): string =>
            // SAFETY: EXPLAIN QUERY PLAN rows always carry a text `detail`.
            (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map((row) => row.detail).join("\n");
        const search = plan(matchSql({ index: "said", text: "said_text" }), `" ic "`);
        const forget = plan(forgetSql("said", "rowid"), "c1");
        db.close();
        expect(search).toMatch(/SCAN said VIRTUAL TABLE INDEX \d+:M/u);
        expect(search).toMatch(/SEARCH line USING INTEGER PRIMARY KEY \(rowid=\?\)/u);
        expect(search).not.toMatch(/said_text/u);
        expect(forget).toMatch(/SEARCH line USING (?:COVERING )?INDEX line_source \(source=\?\)/u);
        expect(forget).toMatch(/SCAN said VIRTUAL TABLE INDEX 0:=/u);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("FTS5 contentless_delete writes and forgets survive 64-bit shadow-table rowids past Number.MAX_SAFE_INTEGER", async () => {
    const dir = mkdtempSync(join(tmpdir(), "said-bigint-"));
    try {
        const index = openSearchIndex(dir);
        try {
            // Re-putting a source triggers a contentless_delete DELETE on FTS5, which writes a tombstone segment to
            // said_data with id >= 2^53 (65537 << 37 = 9007336693694464) — leaving sqlite3_last_insert_rowid() above
            // Number.MAX_SAFE_INTEGER for subsequent DELETE/INSERT statements on the same connection.
            await index.put("c1", "conversation", "1", [{ text: "alpha beta gamma", speaker: "user" }]);
            await index.put("c1", "conversation", "2", [{ text: "alpha beta gamma updated", speaker: "user" }]);
            await index.put("c2", "conversation", "1", [{ text: "delta epsilon zeta", speaker: "user" }]);
            await index.forget("c2");
            const found = await index.search("updated", "conversation", false);
            expect([...found.keys()]).toEqual(["c1"]);
        } finally {
            await index.close();
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
