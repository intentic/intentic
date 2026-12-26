import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { discoverTests } from "./discover.js";

test("finds every test file but those the exclude globs cover, by a folder's name, its path or any other pattern", () => {
    const root = mkdtempSync(join(tmpdir(), "discover-"));
    try {
        for (const path of [
            "a.test.ts",
            "src/b.spec.mjs",
            "src/deep/c.integration.test.tsx",
            "src/not-a-test.ts",
            "src/dist/named.test.ts",
            "out/at-path.test.ts",
            "src/out/kept.test.ts",
            "src/x.eval.test.ts",
        ]) {
            mkdirSync(dirname(join(root, path)), { recursive: true });
            writeFileSync(join(root, path), "");
        }
        expect(discoverTests(["**/dist/**", "out/**", "**/*.eval.test.*"], root).toSorted()).toEqual([
            "a.test.ts",
            "src/b.spec.mjs",
            "src/deep/c.integration.test.tsx",
            "src/out/kept.test.ts",
        ]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
