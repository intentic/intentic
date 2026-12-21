import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { changedFiles } from "../changes/changes.js";
import { followSubmoduleCommit } from "./submodule-follow.js";

// A commit made inside a submodule from the Changes panel left its parent's pointer one commit behind, a row in the parent
// committed by hand after every commit (shinobi-society, 2026-12). Real git throughout: the pointers are git's own.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const commit = (cwd: string, message: string): Promise<string> => sh(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
const SIGNER = { name: "Owner", email: "owner@example.com" };

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const put = async (dir: string, path: string, content: string): Promise<void> => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
};

// A parent recording `path` as a submodule its .gitmodules declares (unless `declared` is false), the pointer at the
// checkout's one commit, and an ordinary file of its own.
const parentWith = async (path: string, declared = true): Promise<{ dir: string; inner: string }> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-submodule-follow-"));
    tempDirs.push(dir);
    const inner = join(dir, path);
    await sh(dir, "init", "-q", "--initial-branch=main");
    await put(dir, "app.ts", "export {};\n");
    await put(inner, "engine.rs", "fn main() {}\n");
    await sh(inner, "init", "-q", "--initial-branch=main");
    await sh(inner, "add", "-A");
    await commit(inner, "engine baseline");
    if (declared) {
        await put(dir, ".gitmodules", `[submodule "engine"]\n\tpath = ${path}\n\turl = https://example.com/engine.git\n`);
    }
    await exec("git", ["-C", dir, "-c", "advice.addEmbeddedRepo=false", "add", "-A"]);
    await commit(dir, "baseline");
    return { dir, inner };
};

// A commit inside the submodule, as the panel makes one there.
const commitInside = async (inner: string, message: string): Promise<string> => {
    await put(inner, "engine.rs", `fn main() { /* ${message} */ }\n`);
    await sh(inner, "add", "-A");
    await commit(inner, message);
    return sh(inner, "rev-parse", "HEAD");
};

const pointer = async (dir: string, path: string, treeish = "HEAD"): Promise<string> => (await sh(dir, "ls-tree", treeish, "--", path)).split(/\s+/)[2] ?? "";

test("a submodule edited inside but still on its recorded commit has no row in its parent; a commit inside gives it one", async () => {
    const { dir, inner } = await parentWith("engine");
    await put(inner, "engine.rs", "fn main() { edited(); }\n");
    await put(inner, "notes.md", "untracked inside\n");
    await put(dir, "app.ts", "export const x = 1;\n");

    expect((await changedFiles(dir)).unstaged.map(({ path }) => path)).toEqual(["app.ts"]);

    await sh(inner, "add", "-A");
    await commit(inner, "feat: edited");
    expect((await changedFiles(dir)).unstaged.map(({ path, status, repository }) => [path, status, repository])).toEqual([
        ["app.ts", "modified", undefined],
        ["engine", "modified", "submodule"],
    ]);
});

test("the parent records the submodule's new commit under the same message, signed, and keeps its own staging out of it", async () => {
    const { dir, inner } = await parentWith("engine");
    await put(dir, "app.ts", "export const staged = 1;\n");
    await sh(dir, "add", "app.ts");
    const head = await commitInside(inner, "feat(engine): faster draws\n\nConversation-Id: c1");

    expect(await followSubmoduleCommit(dir, "engine", SIGNER)).toBe(head);

    expect(await pointer(dir, "engine")).toBe(head);
    expect(await sh(dir, "log", "-1", "--format=%B")).toBe("feat(engine): faster draws\n\nConversation-Id: c1");
    expect(await sh(dir, "log", "-1", "--format=%an <%ae>|%cn <%ce>")).toBe("Owner <owner@example.com>|Owner <owner@example.com>");
    expect(await sh(dir, "show", "--format=", "--name-only", "HEAD")).toBe("engine");
    // The parent's own staging is as it was, the pointer clean in its index, and no row is left for the submodule.
    const after = await changedFiles(dir);
    expect(after.staged.map(({ path }) => path)).toEqual(["app.ts"]);
    expect(after.unstaged).toEqual([]);
});

test("a submodule nested in a folder follows by its full path", async () => {
    const { dir, inner } = await parentWith("crates/engine");
    const head = await commitInside(inner, "fix: nested");

    expect(await followSubmoduleCommit(dir, "crates/engine", SIGNER)).toBe(head);
    expect(await pointer(dir, "crates/engine")).toBe(head);
});

test("a pointer pinned behind the checkout stays where the owner left it", async () => {
    const { dir, inner } = await parentWith("engine");
    const pinned = await pointer(dir, "engine");
    await commitInside(inner, "feat: one");
    await commitInside(inner, "feat: two");
    const before = await sh(dir, "rev-parse", "HEAD");

    expect(await followSubmoduleCommit(dir, "engine", SIGNER)).toBeUndefined();
    expect(await sh(dir, "rev-parse", "HEAD")).toBe(before);
    expect(await pointer(dir, "engine")).toBe(pinned);
});

test("a pointer the parent already staged elsewhere is the owner's, and stays", async () => {
    const { dir, inner } = await parentWith("engine");
    const first = await commitInside(inner, "feat: one");
    await sh(dir, "update-index", "--cacheinfo", `160000,${first},engine`);
    await commitInside(inner, "feat: two");
    const before = await sh(dir, "rev-parse", "HEAD");

    expect(await followSubmoduleCommit(dir, "engine", SIGNER)).toBeUndefined();
    expect(await sh(dir, "rev-parse", "HEAD")).toBe(before);
    expect(await sh(dir, "ls-files", "--stage", "--", "engine")).toContain(first);
});

test("an embedded checkout nothing declares, a detached parent, and a parent mid-merge are left alone", async () => {
    const embedded = await parentWith("engine", false);
    await commitInside(embedded.inner, "feat: inside");
    expect(await followSubmoduleCommit(embedded.dir, "engine", SIGNER)).toBeUndefined();

    const detached = await parentWith("engine");
    await sh(detached.dir, "checkout", "-q", "--detach");
    await commitInside(detached.inner, "feat: inside");
    expect(await followSubmoduleCommit(detached.dir, "engine", SIGNER)).toBeUndefined();

    const merging = await parentWith("engine");
    const before = await sh(merging.dir, "rev-parse", "HEAD");
    // The marker a merge halted on a conflict leaves; git refuses to write it through update-ref.
    await writeFile(join(await sh(merging.dir, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD"), `${before}\n`);
    await commitInside(merging.inner, "feat: inside");
    expect(await followSubmoduleCommit(merging.dir, "engine", SIGNER)).toBeUndefined();
    expect(await sh(merging.dir, "rev-parse", "HEAD")).toBe(before);
});
