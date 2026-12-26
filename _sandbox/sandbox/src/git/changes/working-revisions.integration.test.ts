import { symlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import { newRepo, sh, tempDir, write } from "../git.testing.js";
import { changedFiles } from "./changes.js";
import { stagedSides, unstagedSides } from "./code-counts.js";
import { withRevisions } from "./working-revisions.js";

// A row's revision against a real repository: it holds still while its file does, whatever else in the tree moves, since a
// diff the editor has read is kept for as long as it does.

const revisions = async (dir: string): Promise<Record<string, string | undefined>> => {
    const { head, staged, unstaged, blobs } = await changedFiles(dir);
    return Object.fromEntries([
        ...(await withRevisions(staged, stagedSides(head, blobs))).map((row) => [`staged ${row.path}`, row.revision]),
        ...(await withRevisions(unstaged, unstagedSides(dir, blobs))).map((row) => [`unstaged ${row.path}`, row.revision]),
    ]);
};

test("a row's revision moves with either side of its own diff, and with nothing else", async () => {
    const dir = await newRepo(await tempDir(), { "a.txt": "one\n", "b.txt": "one\n" });
    await write(dir, { "a.txt": "two\n", "b.txt": "two\n", "new.txt": "new\n" });
    await symlink("a.txt", join(dir, "link"));
    const first = await revisions(dir);
    expect(Object.keys(first).toSorted()).toEqual(["unstaged a.txt", "unstaged b.txt", "unstaged link", "unstaged new.txt"]);
    expect(Object.values(first).every((revision) => /^[0-9a-f]{16}$/.test(revision ?? ""))).toBe(true);
    expect(await revisions(dir)).toEqual(first);

    // Another file written, and what a link leads to: only the written file's own row moves.
    await write(dir, { "a.txt": "three\n" });
    const second = await revisions(dir);
    expect(second["unstaged a.txt"]).not.toBe(first["unstaged a.txt"]);
    expect({ ...second, "unstaged a.txt": undefined }).toEqual({ ...first, "unstaged a.txt": undefined });

    // The same size and an older mtime, as a copy that keeps its times leaves it.
    await write(dir, { "b.txt": "2wo\n" });
    await utimes(join(dir, "b.txt"), new Date(0), new Date(0));
    const third = await revisions(dir);
    expect(third["unstaged b.txt"]).not.toBe(second["unstaged b.txt"]);

    // Staged, then edited again: the unstaged row's before is the index now, and the staged row stands still under the edit.
    await sh(dir, "add", "a.txt");
    const staged = await revisions(dir);
    await write(dir, { "a.txt": "four\n" });
    const edited = await revisions(dir);
    expect(edited["staged a.txt"]).toBe(staged["staged a.txt"]);
    expect(edited["unstaged a.txt"]).toEqual(expect.stringMatching(/^[0-9a-f]{16}$/));
    expect(edited["unstaged a.txt"]).not.toBe(second["unstaged a.txt"]);
});
