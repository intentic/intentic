import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, reportGitFailure } from "@intentic/base/git";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { manifestProblems } from "../../store/manifest/manifest-problems.js";
import { newRepo, sh, silentLogger, tempDir, write } from "../git.testing.js";
import { checkGitIntegrity, startGitIntegrity } from "./crash-check.js";
import { looseObjectSound } from "./loose-objects.js";
import { repairRepo } from "./repo-repair.js";

// Real git over a real disk: the damage is a loose object's file with its size and none of its bytes, which is what
// rog's crash left in /history/gits/root on 10-30, and what git itself has to be asked about afterwards.

// A workspace whose root is a repo with a linked worktree, as a conversation's checkout is.
const workspace = async () => {
    const base = await tempDir();
    const [root, historyRoot, worktree] = [join(base, "work"), join(base, "history"), join(base, "wt")];
    await mkdir(historyRoot);
    await newRepo(root, { "kept.rs": "fn kept() {}\n", "changed.rs": "fn before() {}\n" });
    await sh(root, "worktree", "add", "-q", "-b", "agent/x", worktree);
    return { root, historyRoot, worktree, scope: { workspaceRoot: root, historyRoot, logger: silentLogger } };
};

const objectFile = (root: string, sha: string): string => join(root, ".git", "objects", sha.slice(0, 2), sha.slice(2));

// What the crash did: the same length, every byte NUL.
const zero = async (path: string): Promise<void> => {
    const { size } = await stat(path);
    await chmod(path, 0o644);
    await writeFile(path, Buffer.alloc(size));
};

test("a loose object is sound only when it inflates to the object its name hashes", async () => {
    const { root } = await workspace();
    const [sha, other] = [await sh(root, "rev-parse", "HEAD:kept.rs"), await sh(root, "rev-parse", "HEAD:changed.rs")];
    const bytes = await readFile(objectFile(root, sha));
    const read = [looseObjectSound(bytes, sha), looseObjectSound(Buffer.alloc(bytes.length), sha), looseObjectSound(bytes.subarray(0, -4), sha), looseObjectSound(bytes, other)];
    expect(read).toEqual([true, false, false, false]);
});

// The blob from a checkout's file, the tree from an index that still describes it, the ref from its reflog.
test("a zeroed blob, tree and ref come back from what the checkouts and the reflog still hold, and git reads the repository whole", async () => {
    const { root } = await workspace();
    const [head, blob, tree] = [await sh(root, "rev-parse", "HEAD"), await sh(root, "rev-parse", "HEAD:kept.rs"), await sh(root, "rev-parse", "HEAD^{tree}")];
    for (const path of [objectFile(root, blob), objectFile(root, tree), join(root, ".git", "refs", "heads", "agent", "x")]) {
        await zero(path);
    }
    const repair = await repairRepo("root", root, defaultGit, Number.POSITIVE_INFINITY);
    expect([repair.quarantined.toSorted(), repair.rebuilt.toSorted()]).toEqual([[blob, tree].toSorted(), [blob, tree].toSorted()]);
    expect(repair).toMatchObject({ missing: [], refsRestored: ["refs/heads/agent/x"], refsLost: [] });
    expect([await sh(root, "rev-parse", "agent/x"), await sh(root, "cat-file", "-p", blob), await sh(root, "fsck", "--full")]).toEqual([head, "fn kept() {}", ""]);
});

test("a blob nothing on disk holds any more files one card row, which the first pass that finds it back clears", async () => {
    const { root, historyRoot, worktree, scope } = await workspace();
    const sha = await sh(root, "rev-parse", "HEAD:changed.rs");
    for (const dir of [root, worktree]) {
        await write(dir, { "changed.rs": `fn after() {} // ${dir}\n` });
        await sh(dir, "add", "changed.rs");
    }
    await zero(objectFile(root, sha));

    await checkGitIntegrity(scope, "test");
    const [card] = manifestProblems(root, historyRoot);
    expect([card?.path, card?.problems.length]).toEqual(["/history/gits", 1]);
    expect(card?.problems[0]).toMatchObject({ kind: "unreadable", reason: "io", detail: expect.stringContaining("(root) lost 1 git object") });
    expect(card?.problems[0]?.fix).toContain(`git -C ${root} fetch --refetch`);

    // Brought back by hand (a fetch, a copy found elsewhere).
    await write(historyRoot, { "found.rs": "fn before() {}\n" });
    expect(await sh(root, "hash-object", "-w", join(historyRoot, "found.rs"))).toBe(sha);
    await checkGitIntegrity(scope, "test");
    expect(manifestProblems(root, historyRoot)).toEqual([]);
});

// The land on 10-31 06:00 died on the corrupt object with nothing checking the repository; now the sighting starts a pass.
test("a clean boot starts no pass, and a git failing on damaged storage starts one", async () => {
    const { root, scope } = await workspace();
    const sha = await sh(root, "rev-parse", "HEAD:kept.rs");
    await zero(objectFile(root, sha));
    expect(startGitIntegrity(scope, false)).toBeUndefined();
    reportGitFailure(root, `fatal: loose object ${sha} (stored in ${objectFile(root, sha)}) is corrupt`);
    await waitFor(async () => expect(await sh(root, "cat-file", "-p", sha)).toBe("fn kept() {}"), SETTLES);
});
