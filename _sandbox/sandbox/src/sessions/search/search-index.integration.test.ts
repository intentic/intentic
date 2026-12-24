import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openSearchIndex } from "./search-index.js";
import { FORGET_SQL, SEARCH_SQL } from "./search-store.js";

// An `INDEX 0:` plan with no `L` means fts5 was never offered the LIKE and scans every line said. It indexes no UNINDEXED
// column either, so a forget goes through said_rows: a primary key search, then one rowid lookup (`INDEX 0:=`) per line.
test("a search and a forget are each planned through an index, never a scan of every line said", async () => {
    const dir = mkdtempSync(join(tmpdir(), "said-plan-"));
    try {
        const index = openSearchIndex(dir);
        await index.put("c1", "conversation", "1", [{ text: "fix the login redirect", speaker: "user" }]);
        await index.close();
        const db = new DatabaseSync(join(dir, "said.db"));
        const plan = (sql: string, ...args: (string | number)[]): string =>
            // SAFETY: EXPLAIN QUERY PLAN rows always carry a text `detail`.
            (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map((row) => row.detail).join("\n");
        const search = plan(SEARCH_SQL, "conversation", "%login%", "", "", 1);
        const forget = plan(FORGET_SQL, "c1");
        db.close();
        expect(search).toMatch(/VIRTUAL TABLE INDEX \d+:\S*L\d/u);
        expect(forget).toMatch(/SEARCH said_rows USING PRIMARY KEY \(key=\?\)/u);
        expect(forget).toMatch(/VIRTUAL TABLE INDEX 0:=/u);
        expect(forget).not.toMatch(/VIRTUAL TABLE INDEX 0:$/mu);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
