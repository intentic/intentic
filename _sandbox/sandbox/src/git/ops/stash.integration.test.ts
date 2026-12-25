import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { stashApply, stashChanges, stashDrop, stashList, stashPush } from "./stash.js";

// Against real repos: the module reads git's own stash bookkeeping (entry numbering, reflog subject spelling, which
// verbs keep the entry).

const repo = async (): Promise<string> => newRepo(await tempDir(), { "a.txt": "base\n" });
const status = (dir: string): Promise<string> => sh(dir, "status", "--porcelain");
// A repo with one edit of a.txt set aside.
const stashed = async (): Promise<string> => {
    const dir = await repo();
    await write(dir, { "a.txt": "stashed\n" });
    await stashPush(dir, { message: "wip" });
    return dir;
};

test("stashing sets the tree aside, untracked files when asked, and lists newest first with message, branch and files", async () => {
    const dir = await repo();
    expect(await stashList(dir)).toEqual([]);
    expect(await stashPush(dir, {})).toEqual({ ok: false, reason: "nothing to stash" });
    await write(dir, { "a.txt": "one\ntwo\n" });
    expect(await stashPush(dir, {})).toEqual({ ok: true });
    await write(dir, { "new.txt": "brand new\n" });
    expect(await stashPush(dir, { message: "my: wip", includeUntracked: true })).toEqual({ ok: true });
    expect(await status(dir)).toBe("");

    const [named, unnamed] = await stashList(dir);
    const head = await sh(dir, "rev-parse", "HEAD");
    expect(named).toMatchObject({ ref: "stash@{0}", subject: "my: wip", branch: "main", sha: await sh(dir, "rev-parse", "stash@{0}") });
    expect(named?.parents[0]).toBe(head);
    // git's own words for an unnamed one, the branch lifted out.
    expect(unnamed).toMatchObject({ ref: "stash@{1}", subject: `${head.slice(0, 7)} init`, branch: "main" });
    expect(await stashChanges(dir, "stash@{0}")).toMatchObject([{ path: "new.txt", status: "added", additions: 1 }]);
    expect(await stashChanges(dir, "stash@{1}")).toMatchObject([{ path: "a.txt", status: "modified", additions: 2, deletions: 1 }]);

    // Dropping renumbers the rest: a caller must re-read rather than hold an index.
    await stashDrop(dir, "stash@{0}");
    expect(await stashList(dir)).toMatchObject([{ ref: "stash@{0}", sha: unnamed?.sha }]);
});

test("apply keeps the entry and pop drops it", async () => {
    const dir = await stashed();
    expect(await stashApply(dir, "stash@{0}", false)).toEqual({ ok: true });
    expect([await status(dir), (await stashList(dir)).length]).toEqual(["M a.txt", 1]);
    await sh(dir, "checkout", "--", "a.txt");
    expect(await stashApply(dir, "stash@{0}", true)).toEqual({ ok: true });
    expect([await status(dir), await stashList(dir)]).toEqual(["M a.txt", []]);
});

test("a pop that conflicts says so; one refused over local changes or an index mid-merge carries git's words; each keeps the entry", async () => {
    const conflicted = await stashed();
    await commit(conflicted, { "a.txt": "committed\n" });
    expect(await stashApply(conflicted, "stash@{0}", true)).toEqual({ ok: false, reason: "conflict" });

    const dirty = await stashed();
    await write(dirty, { "a.txt": "uncommitted\n" });
    expect(await stashApply(dirty, "stash@{0}", true)).toEqual({
        ok: false,
        reason: "error: Your local changes to the following files would be overwritten by merge:",
    });
    expect(await readFile(join(dirty, "a.txt"), "utf8")).toBe("uncommitted\n");

    // Unmerged entries a merge left before the apply are git refusing to start, not a conflict of its own.
    const merging = await stashed();
    await sh(merging, "checkout", "-q", "-b", "other");
    await commit(merging, { "a.txt": "theirs\n" });
    await sh(merging, "checkout", "-q", "main");
    await commit(merging, { "a.txt": "mine\n" });
    await expect(sh(merging, "merge", "other")).rejects.toThrow();
    const refused = await stashApply(merging, "stash@{0}", true);
    expect(refused).toEqual({ ok: false, reason: expect.not.stringMatching(/^conflict$/u) });

    for (const dir of [conflicted, dirty, merging]) {
        expect(await stashList(dir)).toHaveLength(1);
    }
});
