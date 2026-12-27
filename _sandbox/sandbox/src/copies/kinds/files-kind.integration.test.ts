import { existsSync } from "node:fs";
import { readdir, readFile, readlink, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { CopySandbox } from "../engine/engine.testing.js";
import { contentSandbox, copied, itemOf, makeRepo, planned, undone, write } from "./content-kinds.testing.js";

// A person's own files between two sandboxes: which of them are listed and which stay, and that a folder that is replaced
// keeps what is nobody's to replace and comes back whole.

const open: CopySandbox[] = [];
const pair = async (): Promise<{ readonly from: CopySandbox; readonly to: CopySandbox }> => {
    const [from, to] = [await contentSandbox("source"), await contentSandbox("target")];
    open.push(from, to);
    return { from, to };
};
afterEach(async () => {
    await Promise.all(open.splice(0).map(async (sandbox) => sandbox.close()));
});

const read = async (sandbox: CopySandbox, path: string): Promise<string | undefined> =>
    await readFile(join(sandbox.workspace, path), "utf8").catch(() => undefined);

test("what is a person's own is listed, and dependencies, build output, state and keys stay", async () => {
    const { from, to } = await pair();
    write(from.workspace, {
        ".gitignore": "*.log\nold/\n",
        "docs/plan.md": "plan",
        "docs/node_modules/x/index.js": "x",
        "docs/noise.log": "noise",
        "docs/old/a": "a",
        "docs/.env": "TOKEN=hunter2",
        "docs/deep/.env.local": "OTHER=hunter3",
        "public/index.html": "hello",
        "node_modules/y/index.js": "y",
        "refs/lib/a.ts": "a",
        ".intentic/skills/a.md": "a",
        "AGENTS.md": "rules",
        ".env": "TOP=hunter4",
        "note.txt": "note",
        "only-repos/app/keep": "",
    });
    await symlink("note.txt", join(from.workspace, "link"));
    await makeRepo(from, "only-repos/app", { "a.ts": "a" });
    const plan = await planned(to, from, false);
    expect(
        plan.items
            .filter(({ kind }) => kind === "files")
            .map(({ id, credentials, recommended, expandable }) => [id, credentials, recommended, expandable]),
    ).toEqual([
        ["files:.env", true, expect.anything(), false],
        ["files:.gitignore", false, true, false],
        ["files:docs", false, true, true],
        ["files:link", false, true, false],
        ["files:note.txt", false, true, false],
        ["files:public", false, false, true],
    ]);
    const inside = await to.engine().children(plan.token, "files:docs");
    expect(inside.map(({ id }) => id)).toEqual(["files:docs/.env", "files:docs/deep", "files:docs/plan.md"]);
    expect(await to.engine().children(plan.token, "files:../etc")).toEqual([]);

    const job = await copied(to, plan, ["files:docs", "files:link", "files:docs/deep"]);
    expect(job.items.map(({ id, phase }) => [id, phase])).toEqual([
        ["files:docs", "done"],
        ["files:link", "done"],
    ]);
    expect(job.items[0]?.next).toEqual({ kind: "add-credential", note: "2 files with keys stayed: .env, deep/.env.local" });
    expect(await readlink(join(to.workspace, "link"))).toBe("note.txt");
    expect((await readdir(join(to.workspace, "docs"))).toSorted()).toEqual(["deep", "plan.md"]);
    expect(JSON.stringify(await to.engine().state())).not.toContain("hunter");
});

test("a folder that is replaced keeps its repositories and this machine's keys, and comes back whole", async () => {
    const { from, to } = await pair();
    write(from.workspace, { "work/a.md": "theirs", "work/sub/b.md": "theirs", "work/.env": "KEY=theirs" });
    await makeRepo(from, "work/their-app", { "a.ts": "theirs" });
    write(to.workspace, { "work/a.md": "mine", "work/mine.md": "mine", "work/.env": "KEY=mine", "work/sub/c.md": "mine" });
    const mine = await makeRepo(to, "work/my-app", { "a.ts": "mine" });
    write(mine, { "uncommitted.ts": "mine" });
    const plan = await planned(to, from, false);
    expect(itemOf(plan, "files:work")).toMatchObject({ state: "changed", recommended: false });
    const job = await copied(to, plan, ["files:work"]);
    expect(job.items[0]).toMatchObject({ phase: "done", undoable: true });
    expect(await read(to, "work/a.md")).toBe("theirs");
    expect(await read(to, "work/sub/b.md")).toBe("theirs");
    expect(await read(to, "work/mine.md")).toBeUndefined();
    // Never sent, so the one that was here goes on.
    expect(await read(to, "work/.env")).toBe("KEY=mine");
    expect(await read(to, "work/my-app/uncommitted.ts")).toBe("mine");
    expect(existsSync(join(to.workspace, "work/their-app"))).toBe(false);
    write(to.workspace, { "work/my-app/later.ts": "later" });

    const back = await undone(to, job);
    expect(back.items[0]?.phase).toBe("undone");
    expect(await read(to, "work/a.md")).toBe("mine");
    expect(await read(to, "work/mine.md")).toBe("mine");
    expect(await read(to, "work/sub/c.md")).toBe("mine");
    expect(existsSync(join(to.workspace, "work/sub/b.md"))).toBe(false);
    expect(await read(to, "work/my-app/later.ts")).toBe("later");
    await to.engine().dismiss();
    expect((await planned(to, from)).items.find(({ id }) => id === "files:work")?.state).toBe("changed");
});

test("the same folder at both ends is the same whatever its times, and one inside a folder lands with the folders it needs", async () => {
    const { from, to } = await pair();
    write(from.workspace, { "a/same.md": "same", "b/c/d/e.md": "deep", "b/other.md": "other" });
    write(to.workspace, { "a/same.md": "same" });
    const plan = await planned(to, from);
    expect(itemOf(plan, "files:a")).toMatchObject({ state: "same", bytes: 4 });
    // One folder at a time, as they are opened.
    expect((await to.engine().children(plan.token, "files:b")).map(({ id }) => id)).toEqual(["files:b/c", "files:b/other.md"]);
    const inside = await to.engine().children(plan.token, "files:b/c");
    expect(inside).toMatchObject([{ id: "files:b/c/d", state: "new" }]);
    const job = await copied(to, plan, ["files:b/c/d"]);
    expect(await read(to, "b/c/d/e.md")).toBe("deep");
    expect(await read(to, "b/other.md")).toBeUndefined();
    await undone(to, job);
    expect(existsSync(join(to.workspace, "b"))).toBe(false);
});

test("what came here since the list was read is not replaced", async () => {
    const { from, to } = await pair();
    write(from.workspace, { "a/theirs.md": "theirs" });
    const plan = await planned(to, from);
    write(to.workspace, { "a/mine.md": "mine" });
    const job = await copied(to, plan, ["files:a"]);
    expect(job.items[0]).toMatchObject({ phase: "failed", error: "a came here since the list was read. Read it again to replace it." });
    expect(await read(to, "a/mine.md")).toBe("mine");
});
