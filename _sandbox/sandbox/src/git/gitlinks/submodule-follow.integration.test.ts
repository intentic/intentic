import { join } from "node:path";
import { changedFiles } from "../changes/changes.js";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { followSubmoduleCommit } from "./submodule-follow.js";

// A commit made inside a submodule from the Changes panel left its parent's pointer one commit behind, a row in the parent
// committed by hand after every commit (shinobi-society, 2026-12). Real git throughout: the pointers are git's own.

const SIGNER = { name: "Owner", email: "owner@example.com" };

// A parent recording `path` as a submodule its .gitmodules declares (unless `declared` is false), the pointer at the
// checkout's one commit, and an ordinary file of its own.
const parentWith = async (path = "engine", declared = true): Promise<{ dir: string; inner: string }> => {
    const dir = await tempDir();
    const inner = await newRepo(join(dir, path), { "engine.rs": "fn main() {}\n" });
    await newRepo(dir, { "app.ts": "export {};\n", ...(declared ? { ".gitmodules": `[submodule "${path}"]\n\tpath = ${path}\n\turl = https://example.com/${path}.git\n` } : {}) });
    return { dir, inner };
};
const commitInside = (inner: string, message: string): Promise<string> => commit(inner, { "engine.rs": `fn main() { /* ${message} */ }\n` }, message);

test("a submodule edited inside but still on its recorded commit has no row in its parent; a commit inside gives it one", async () => {
    const { dir, inner } = await parentWith();
    await write(inner, { "engine.rs": "fn main() { edited(); }\n", "notes.md": "untracked inside\n" });
    expect((await changedFiles(dir)).unstaged).toEqual([]);

    await commit(inner);
    expect((await changedFiles(dir)).unstaged).toMatchObject([{ path: "engine", status: "modified", repository: "submodule" }]);
});

test.each(["engine", "crates/engine"])("the parent records %s's new commit under the same message, signed, and keeps its own staging out of it", async (path) => {
    const { dir, inner } = await parentWith(path);
    await write(dir, { "app.ts": "export const staged = 1;\n" });
    await sh(dir, "add", "app.ts");
    const head = await commitInside(inner, "feat(engine): faster draws\n\nConversation-Id: c1");

    expect(await followSubmoduleCommit(dir, path, SIGNER)).toBe(head);

    expect(await sh(dir, "rev-parse", `HEAD:${path}`)).toBe(head);
    expect(await sh(dir, "log", "-1", "--format=%an <%ae>|%cn <%ce>%n%B")).toBe(
        "Owner <owner@example.com>|Owner <owner@example.com>\nfeat(engine): faster draws\n\nConversation-Id: c1",
    );
    expect(await sh(dir, "show", "--format=", "--name-only", "HEAD")).toBe(path);
    // The parent's own staging is as it was, the pointer clean in its index, and no row is left for the submodule.
    const after = await changedFiles(dir);
    expect(after.staged.map((row) => row.path)).toEqual(["app.ts"]);
    expect(after.unstaged).toEqual([]);
});

type Parent = Awaited<ReturnType<typeof parentWith>>;
test.each<[string, (parent: Parent) => Promise<unknown>, boolean?]>([
    ["pinned behind the checkout", ({ inner }) => commitInside(inner, "feat: one")],
    ["the parent already staged elsewhere", async ({ dir, inner }) => sh(dir, "update-index", "--cacheinfo", `160000,${await commitInside(inner, "feat: one")},engine`)],
    ["nothing declares", async () => {}, false],
    ["of a detached parent", ({ dir }) => sh(dir, "checkout", "-q", "--detach")],
    // The marker a merge halted on a conflict leaves; git refuses to write it through update-ref.
    ["of a parent mid-merge", async ({ dir }) => write(dir, { ".git/MERGE_HEAD": `${await sh(dir, "rev-parse", "HEAD")}\n` })],
])("a pointer %s stays where the owner left it", async (_, set, declared = true) => {
    const parent = await parentWith("engine", declared);
    await set(parent);
    await commitInside(parent.inner, "feat: inside");
    const state = (): Promise<string[]> => Promise.all([sh(parent.dir, "rev-parse", "HEAD"), sh(parent.dir, "ls-files", "--stage")]);
    const before = await state();

    expect(await followSubmoduleCommit(parent.dir, "engine", SIGNER)).toBeUndefined();
    expect(await state()).toEqual(before);
});
