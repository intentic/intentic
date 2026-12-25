import { additionPatch, MAX_PATCH_BYTES, partialDiff } from "./diff-partial.js";

// The bargain with git: given its stdout, what reaches the browser and what the response says when nothing can. What
// each row compares is changes.integration.test.ts's.

const diffOf = (stdout: string | Error) => partialDiff(() => (stdout instanceof Error ? Promise.reject(stdout) : Promise.resolve(stdout)), ["HEAD", "--", "x"], { before: 900_000, after: undefined });
const bytes = (patch: string | undefined): number => Buffer.byteLength(patch ?? "", "utf8");

test("ships the hunks of the one file without the headers no one can apply, or the sizes alone where git has none", async () => {
    const file = "diff --git a/x b/x\nindex 89715aa..db2085f 100644\n--- a/x\n+++ b/x\n@@ -4,3 +4,3 @@\n a\n-b\n+B";
    const sizes = { beforeBytes: 900_000 };
    expect(await diffOf(`${file}\n${file}`)).toEqual({ binary: false, partial: { ...sizes, patch: "@@ -4,3 +4,3 @@\n a\n-b\n+B" } });
    expect(await diffOf("Binary files a/x and b/x differ\n")).toEqual({ binary: true, partial: sizes });
    expect(await diffOf(new Error("fatal: bad revision"))).toEqual({ binary: false, partial: sizes });
});

test("past the budget the patch stops at a region's end, or at a line where one region is over it alone", async () => {
    const region = (start: number): string => `@@ -${start},3 +${start},3 @@\n ${"a".repeat(40_000)}\n-b\n+B`;
    const regions = [10, 1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000].map(region);
    expect((await diffOf(regions.join("\n"))).partial).toEqual({ beforeBytes: 900_000, patch: regions.slice(0, 6).join("\n"), more: true });

    const rows = Array.from({ length: 200_000 }, (_, index) => `line ${index}`);
    // The `+` prefixes count too: a head within the budget must not be written past it.
    for (const { patch, more } of [(await diffOf(`@@ -0,0 +1,200000 @@\n+${rows.join("\n+")}`)).partial, additionPatch(rows.join("\n"), true)]) {
        expect(more).toBe(true);
        expect(bytes(patch)).toBeLessThanOrEqual(MAX_PATCH_BYTES);
        expect(patch).toMatch(/^@@ -0,0 \+1,200000 @@\n\+line 0\n[^]*\n\+line \d+$/);
    }
});

test("a file with no counterpart is its lines as additions, no phantom last one, and more where its head stopped short", () => {
    for (const text of ["a\nb\n", "a\nb"]) {
        expect(additionPatch(text, true)).toEqual({ patch: "@@ -0,0 +1,2 @@\n+a\n+b", more: false });
    }
    expect(additionPatch("a\nb\n", false).more).toBe(true);
});
