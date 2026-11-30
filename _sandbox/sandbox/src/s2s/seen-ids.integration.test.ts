import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S2S_SEEN_IDS_MS } from "@intentic/sandbox-contract/schemas/s2s";
import { sqliteSeenIds } from "./seen-ids.js";
import { openS2sDb } from "./store/s2s-db.js";

// The ids taken are rows of s2s.db: a restart (a new handle on the same file) remembers them, and an id past its thirty
// days is no longer remembered.

test("each id taken is remembered across a restart, for thirty days and no longer", async () => {
    const history = mkdtempSync(join(tmpdir(), "seen-ids-"));
    let now = 1_000;
    const seen = sqliteSeenIds(openS2sDb(history), () => now);
    await seen.add("one");
    now = 2_000;
    await seen.add("two");
    expect([await seen.has("one"), await seen.has("two"), await seen.has("three")]).toEqual([true, true, false]);

    const restarted = sqliteSeenIds(openS2sDb(history), () => now);
    expect([await restarted.has("one"), await restarted.has("two")]).toEqual([true, true]);
    // Thirty days after "one" it is still remembered; a millisecond past, no more.
    now = 1_000 + S2S_SEEN_IDS_MS;
    expect(await restarted.has("one")).toBe(true);
    now += 1;
    expect([await restarted.has("one"), await restarted.has("two")]).toEqual([false, true]);
});
