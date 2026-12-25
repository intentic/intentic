import { commit, newRepo, sh, tempDir } from "../git.testing.js";
import { undoableAction, undoLastAction } from "./undo.js";

// Against real repos: every claim is about what git writes into a reflog (subject wording per verb, which ref gets an
// entry).

const head = (dir: string): Promise<string> => sh(dir, "rev-parse", "HEAD");

test("the last commit is undone softly, a reset hard, each back to where the branch was; the first commit is nothing to undo", async () => {
    const dir = await newRepo(await tempDir());
    expect(await undoableAction(dir)).toBeUndefined();
    const first = await head(dir);
    const second = await commit(dir, { "a.txt": "two\n" }, "two");
    expect(await undoableAction(dir)).toEqual({ kind: "commit", description: "commit: two", branch: "main", sha: second, previousSha: first, changesWorkingTree: false });
    expect(await undoLastAction(dir, first, false)).toMatchObject({ ok: true });
    // The undone commit's content stays on disk, staged, as it was before the commit.
    expect([await head(dir), await sh(dir, "status", "--porcelain")]).toEqual([first, "A  a.txt"]);

    const again = await commit(dir);
    await sh(dir, "reset", "-q", "--hard", "HEAD~1");
    expect(await undoableAction(dir)).toMatchObject({ kind: "reset", previousSha: again, changesWorkingTree: true });
    expect(await undoLastAction(dir, again, true)).toMatchObject({ ok: true });
    expect([await head(dir), await sh(dir, "status", "--porcelain")]).toEqual([again, ""]);
});

test("each verb is named by what it was, not by the commit it made", async () => {
    const dir = await newRepo(await tempDir());
    await sh(dir, "checkout", "-q", "-b", "other");
    const picked = await commit(dir, { "b.txt": "b\n" }, "theirs");
    await commit(dir, { "c.txt": "c\n" }, "more");
    await sh(dir, "checkout", "-q", "main");
    const kinds: (string | undefined)[] = [];
    for (const args of [["commit", "--allow-empty", "-m", "one"], ["commit", "--amend", "--allow-empty", "-m", "two"], ["cherry-pick", picked], ["revert", "--no-edit", "HEAD"], ["merge", "-m", "in", "other"], ["rebase", "--force-rebase", "HEAD~1"]]) {
        await sh(dir, ...args);
        kinds.push((await undoableAction(dir))?.kind);
    }
    expect(kinds).toEqual(["commit", "amend", "cherry-pick", "revert", "merge", "rebase"]);
});

// HEAD's reflog records checkouts, so after switching branches its previous entry belongs to a different one.
test("reads this branch's own history, and offers nothing on a detached HEAD or part-way through a rebase", async () => {
    const dir = await newRepo(await tempDir());
    const base = await head(dir);
    await sh(dir, "checkout", "-q", "-b", "feature");
    await commit(dir, { "a.txt": "theirs\n" }, "feature work");
    await sh(dir, "checkout", "-q", "main");
    expect(await undoableAction(dir)).toBeUndefined();
    await commit(dir, { "a.txt": "ours\n" }, "main work");
    expect(await undoableAction(dir)).toMatchObject({ previousSha: base });
    await expect(sh(dir, "rebase", "feature")).rejects.toThrow();
    expect(await undoableAction(dir)).toBeUndefined();
    await sh(dir, "rebase", "--abort");
    await sh(dir, "checkout", "-q", "--detach");
    expect(await undoableAction(dir)).toBeUndefined();
});

// Two viewers (two browsers, or a browser and an agent) can be looking at the same repo at once.
test("an undo prepared against a stale position is refused with nothing moved", async () => {
    const dir = await newRepo(await tempDir());
    const stale = await head(dir);
    await commit(dir, {}, "two");
    const third = await commit(dir, {}, "three");
    expect(await undoLastAction(dir, stale, false)).toEqual({ ok: false, reason: expect.stringContaining("moved") });
    expect(await head(dir)).toBe(third);
});
