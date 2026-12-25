import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { LineStat } from "@intentic/code-read";
import { siblingModule, workerCalls } from "@intentic/base/worker-calls";
import { tempDir } from "../git.testing.js";
import type { CodeCountAsk, CodeCountThread } from "./code-counts.js";

// The counting thread against a real grammar and a real cache file.

// One thread's lifetime, as a restart bounds it: started, asked, closed.
const countOnce = async (thread: CodeCountThread, ask: CodeCountAsk): Promise<LineStat | undefined> => {
    const calls = workerCalls<CodeCountAsk>(siblingModule(import.meta, "code-counts-worker"), thread);
    try {
        return await calls.call<LineStat | undefined>(ask);
    } finally {
        await calls.close();
    }
};

const edit: CodeCountAsk = { path: "a.ts", before: "const a = 1;\n", after: "// why\nconst a = 1;\nconst b = 2;\n" };
// Past lineStat's table budget: every line of each side differs, so there is no common head or tail to trim.
const lines = (name: string): string => Array.from({ length: 1100 }, (_, line) => `const ${name}${line} = ${line};`).join("\n");
const apart: CodeCountAsk = { path: "a.ts", before: lines("a"), after: lines("b") };

test("what one thread counted, or found too far apart to count, the next reads off disk, and only for the same two texts", async () => {
    const thread = { cachePath: join(await tempDir(), "code-counts.db") };
    expect(await countOnce(thread, edit)).toEqual({ additions: 1, deletions: 0 });
    expect(await countOnce(thread, apart)).toBeUndefined();

    // Rewritten behind the thread's back: numbers no tokenizer would produce prove the next answers came off disk.
    const db = new DatabaseSync(thread.cachePath);
    expect(db.prepare("UPDATE counts SET additions = 99, deletions = 98").run().changes).toBe(2);
    db.close();

    expect(await countOnce(thread, edit)).toEqual({ additions: 99, deletions: 98 });
    expect(await countOnce(thread, apart)).toEqual({ additions: 99, deletions: 98 });
    expect(await countOnce(thread, { ...edit, after: `${edit.after}const c = 3;\n` })).toEqual({ additions: 2, deletions: 0 });
});
