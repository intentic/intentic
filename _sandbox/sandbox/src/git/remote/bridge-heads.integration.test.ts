import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { createBridgeHeads } from "./bridge-heads.js";

// Real git dirs under a temp /history/gits, laid out as the sandbox keeps them (a checkout whose `.git` was moved there,
// named by its URI-encoded repo id), so what git writes is what the reader parses.

// A repository with one commit, its git dir at gits/<entry>.
const repoAt = async (root: string, entry: string): Promise<string> => newRepo(join(root, "checkouts", entry), { "a.txt": "one\n" }, join(root, "gits", entry));

const history = async (): Promise<string> => {
    const root = await tempDir();
    await mkdir(join(root, "gits", "not-a-repo"), { recursive: true });
    return root;
};

test("each repository's branch and tip by its decoded id, and what a bridge cannot follow said as such", async () => {
    const root = await history();
    const tip = await sh(await repoAt(root, encodeURIComponent("extensions/notes")), "rev-parse", "HEAD");
    await repoAt(root, "root");
    await sh(await repoAt(root, "detached"), "checkout", "-q", "--detach");
    await repoAt(root, "reftable");
    await repoAt(root, "symbolic");
    await write(join(root, "gits"), { "reftable/HEAD": "ref: refs/heads/.invalid\n", "symbolic/refs/heads/main": "ref: refs/heads/other\n" });
    await sh(root, "init", "-q", "--initial-branch=main", `--separate-git-dir=${join(root, "gits", "unborn")}`, join(root, "unborn"));
    expect(await createBridgeHeads(root).list()).toEqual([
        { repo: "detached" },
        { repo: "extensions/notes", branch: "main", tip },
        { repo: "reftable", probe: true },
        { repo: "symbolic", branch: "main", probe: true },
        { repo: "unborn", branch: "main" },
    ]);
    // No gits folder yet.
    expect(await createBridgeHeads(await tempDir()).list()).toEqual([]);
});

test("a commit, a branch switch, packed refs and a ref replaced within one mtime tick all read as they are, from one reader", async () => {
    const root = await history();
    const checkout = await repoAt(root, "proj");
    const first = await sh(checkout, "rev-parse", "HEAD");
    const heads = createBridgeHeads(root);
    expect(await heads.list()).toEqual([{ repo: "proj", branch: "main", tip: first }]);
    const second = await commit(checkout, { "a.txt": "two\n" });
    expect(await heads.list()).toEqual([{ repo: "proj", branch: "main", tip: second }]);
    await sh(checkout, "checkout", "-q", "-b", "feature", first);
    // Every ref packed and the loose files gone.
    await sh(checkout, "pack-refs", "--all");
    expect(await heads.list()).toEqual([{ repo: "proj", branch: "feature", tip: first }]);
    await sh(checkout, "checkout", "-q", "main");
    expect(await heads.list()).toEqual([{ repo: "proj", branch: "main", tip: second }]);

    // As git moves a ref: a new file renamed over the old one, the same size, twice within a tick.
    for (const moved of ["e".repeat(40), "f".repeat(40)]) {
        const ref = join(root, "gits", "proj", "refs", "heads");
        await write(ref, { "main.lock": `${moved}\n` });
        await rename(join(ref, "main.lock"), join(ref, "main"));
        expect(await heads.list()).toEqual([{ repo: "proj", branch: "main", tip: moved }]);
    }
});
