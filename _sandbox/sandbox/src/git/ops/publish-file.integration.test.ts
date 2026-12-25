import { commit, newRepo, published, sh, tempDir, write } from "../git.testing.js";
import { defaultBranchOf, publishFile } from "./publish-file.js";

// Against real git: what's pinned is what a creator would experience as the button lying (a swept-up staged file, an
// unreadable push, a failing second press).

const publish = (dir: string, content = "claim-abc\n") =>
    publishFile(dir, { path: ".claim", content, message: "Claim the acme publisher name" }, (text) => write(dir, { ".claim": text }));

test("commits that file alone and pushes it to the default branch, leaving other staged and unstaged work where it was", async () => {
    const { clone, origin } = await published();
    await write(clone, { "staged.txt": "mine\n", "readme.md": "edited\n" });
    await sh(clone, "add", "staged.txt");
    const at = { ok: true, wrote: true, pushed: true, branch: "main", defaultBranch: "main" };
    expect(await publish(clone)).toEqual({ ...at, committed: true });
    expect(await sh(origin, "show", "main:.claim")).toBe("claim-abc");
    expect(await sh(clone, "show", "--name-only", "--format=", "HEAD")).toBe(".claim");
    expect(await sh(clone, "diff", "--cached", "--name-only")).toBe("staged.txt");
    expect(await sh(clone, "diff", "--name-only")).toBe("readme.md");
    // A second press commits nothing and still succeeds; other content replaces the claim.
    expect(await publish(clone)).toEqual({ ...at, committed: false });
    expect(await publish(clone, "claim-mine\n")).toEqual({ ...at, committed: true });
    expect(await sh(origin, "show", "main:.claim")).toBe("claim-mine");
});

// Refused before anything is written: a push from a side branch would leave a commit nobody can verify, and git rejects a
// partial commit mid-merge only after staging.
test("refuses with nothing written off the default branch, part-way through a merge, or with no remote", async () => {
    const { clone } = await published();
    await sh(clone, "checkout", "-q", "-b", "side");
    await commit(clone, { "readme.md": "side\n" });
    const idle = { ok: false, wrote: false, committed: false, pushed: false };
    expect(await publish(clone)).toMatchObject({ ...idle, branch: "side", defaultBranch: "main", reason: expect.stringMatching(/side.*main/u) });

    await sh(clone, "checkout", "-q", "main");
    await commit(clone, { "readme.md": "main\n" });
    await expect(sh(clone, "merge", "side")).rejects.toThrow();
    expect(await publish(clone)).toEqual({ ...idle, reason: expect.stringContaining("merge") });

    const lonely = await newRepo(await tempDir());
    expect(await publish(lonely)).toMatchObject({ ...idle, reason: expect.stringContaining("no remote") });
    expect(await sh(lonely, "status", "--porcelain")).toBe("");
});

test("reads the default branch from the clone, and from the remote when the clone has no origin/HEAD", async () => {
    const { clone } = await published();
    expect(await defaultBranchOf(clone, "origin")).toBe("main");
    await sh(clone, "remote", "set-head", "origin", "--delete");
    expect(await defaultBranchOf(clone, "origin")).toBe("main");
});
