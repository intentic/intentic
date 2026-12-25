import type { GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { newRepo, sh, tempDir, write } from "../git.testing.js";
import { changedFiles } from "./changes.js";
import { stagedSides, unstagedSides, withCodeCounts } from "./code-counts.js";

// Against a real repo and real grammars: a row's code-only count must describe the same comparison its diff does.

test("each side of the review counts its own comparison as code, comments left to git's numbers and an unknown type uncounted", async () => {
    const two = "const a = 1;\nconst b = 2;\n";
    const dir = await newRepo(await tempDir(), { "both.ts": two, "note.ts": two, "gone.ts": two });
    await write(dir, { "both.ts": `// why\n${two}const c = 3;\n` });
    await sh(dir, "add", "-A");
    await write(dir, {
        "both.ts": `// why\n// and what\n${two}const c = 3;\n`,
        "note.ts": `// a note\n${two}`,
        "gone.ts": undefined,
        "new.ts": "// a header\nconst b = 1;\n",
        "notes.unknownext": "one\ntwo\n",
    });
    const { head, staged, unstaged, blobs } = await changedFiles(dir);
    const code = (rows: readonly GitChange[]) => Object.fromEntries(rows.map(({ path, code: counted }) => [path, counted && [counted.additions, counted.deletions]]));
    expect(code(await withCodeCounts(dir, staged, stagedSides(head, blobs)))).toEqual({ "both.ts": [1, 0] });
    expect(code(await withCodeCounts(dir, unstaged, unstagedSides(dir, blobs)))).toEqual({
        "both.ts": [0, 0],
        "note.ts": [0, 0],
        "gone.ts": [0, 2],
        "new.ts": [1, 0],
        "notes.unknownext": undefined,
    });
});
