import { unlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import { observeGitCommands } from "@intentic/base/git";
import { changesAgainstBase, changesBetweenRefs } from "../../../git/changes/changes.js";
import { MAX_FILE_DIFF_BYTES } from "../../../git/changes/diff-partial.js";
import { commitAll, commitFiles, headOf, lines, sh, tempDir, write } from "../tests/land-workspace.testing.js";
import { revisionsOf } from "./review-revisions.js";

// Against a real repo: a revision has to move on any edit to either side of a row's diff, the reword that keeps both
// line counts above all, and hold still across re-reads, across a capture that commits the same bytes, and for every
// other row. A reader's "reviewed" mark is held against it.

// A repo whose first commit is the anchor every case measures from; answers the anchor's sha.
const tempRepo = async (): Promise<{ dir: string; base: string }> => {
    const dir = await tempDir();
    await sh(dir, "init", "-q");
    return { dir, base: await commitFiles(dir, { "a.ts": lines(), "b.ts": lines({ 1: "b" }), "gone.ts": "gone\n" }) };
};

// What the review reads for the checkout: each row's revision, by its path.
const read = async (dir: string, base: string): Promise<Record<string, string | undefined>> => {
    const rows = await changesAgainstBase(dir, base, []);
    const revisions = await revisionsOf(dir, [base], rows);
    return Object.fromEntries(rows.map((row, index) => [row.path, revisions[index]]));
};

test("any rewrite moves its own row's revision and no other's: a reword, a same-size untracked one, a renamed file's", async () => {
    const { dir, base } = await tempRepo();
    await sh(dir, "mv", "b.ts", "moved.ts");
    await write(dir, { "a.ts": lines({ 1: "reworded 1" }), "new.ts": "const x = 1;\n" });
    let before = await read(dir, base);
    expect(Object.keys(before).sort()).toEqual(["a.ts", "moved.ts", "new.ts"]);
    for (const [path, content] of [
        ["a.ts", lines({ 1: "reworded 2" })],
        ["new.ts", "const y = 1;\n"],
        ["moved.ts", lines({ 1: "b", 2: "changed" })],
    ] as const) {
        await write(dir, { [path]: content });
        const after = await read(dir, base);
        expect(Object.keys(after).filter((each) => after[each] !== before[each])).toEqual([path]);
        before = after;
    }
});

test("the same bytes keep every revision once a turn's capture commits them, read from the checkout or between two commits", async () => {
    const { dir, base } = await tempRepo();
    await write(dir, { "a.ts": lines({ 1: "reworded" }), "new.ts": "export {};\n" });
    await unlink(join(dir, "gone.ts"));
    const dirty = await read(dir, base);
    expect(Object.keys(dirty).sort()).toEqual(["a.ts", "gone.ts", "new.ts"]);

    await commitAll(dir, "capture");
    expect(await read(dir, base)).toEqual(dirty);
    const tip = await headOf(dir);
    const rows = await changesBetweenRefs(dir, base, tip);
    const revisions = await revisionsOf(dir, [base, tip], rows);
    expect(Object.fromEntries(rows.map((row, index) => [row.path, revisions[index]]))).toEqual(dirty);
});

test("a re-read hashes only what was written since, never a file past the diff cap, whose rewrite still moves it", async () => {
    const { dir, base } = await tempRepo();
    const big = "x".repeat(MAX_FILE_DIFF_BYTES + 1);
    await write(dir, { "a.ts": lines({ 1: "reworded" }), "new.ts": "export {};\n", "big.txt": big });
    const hashed: (readonly string[])[] = [];
    observeGitCommands(({ args }) => void (args.includes("hash-object") && hashed.push(args.slice(args.indexOf("--") + 1))));
    const first = await read(dir, base);
    await read(dir, base);
    expect(hashed).toEqual([["a.ts", "new.ts"]]);

    // Touched without a change: hashed again, to the same revision.
    const later = new Date(Date.now() + 60_000);
    await utimes(join(dir, "a.ts"), later, later);
    await write(dir, { "big.txt": `${big}y` });
    const again = await read(dir, base);
    expect(hashed.slice(1)).toEqual([["a.ts"]]);
    expect(again["a.ts"]).toBe(first["a.ts"]);
    expect(again["big.txt"]).not.toBe(first["big.txt"]);
});
