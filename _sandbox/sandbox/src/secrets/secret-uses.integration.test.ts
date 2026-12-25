import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileSecretUses } from "./secret-uses.js";

/* The use ledger: append-only rows on disk, capped, newest-last, what the inventory joins as "last used". */

const store = () => fileSecretUses(join(mkdtempSync(join(tmpdir(), "secret-uses-")), "secret-uses.json"));

test("the ledger is capped: a what-happened-recently surface, not an archive", async () => {
    const uses = store();
    for (let index = 0; index < 230; index += 1) {
        await uses.record({ name: `K${index}`, lane: "shell", at: index });
    }
    const all = await uses.all();
    expect(all).toHaveLength(200);
    // Newest kept, oldest dropped.
    expect(all[0]?.name).toBe("K30");
    expect(all.at(-1)?.name).toBe("K229");
});
