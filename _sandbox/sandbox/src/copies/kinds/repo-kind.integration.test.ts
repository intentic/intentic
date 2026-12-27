import { existsSync } from "node:fs";
import { chmod, lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { discoverRepos } from "../../workspace/layout/repo-discovery.js";
import type { CopySandbox } from "../engine/engine.testing.js";
import { contentSandbox, copied, git, itemOf, makeRepo, planned, undone, write } from "./content-kinds.testing.js";

// A repository between two sandboxes: it lands as one the daemon keeps, with everything uncommitted and every branch, and
// nothing in it that is a key when keys stay.

const open: CopySandbox[] = [];
const pair = async (): Promise<{ readonly from: CopySandbox; readonly to: CopySandbox }> => {
    const [from, to] = [await contentSandbox("source"), await contentSandbox("target")];
    open.push(from, to);
    return { from, to };
};
afterEach(async () => {
    await Promise.all(open.splice(0).map(async (sandbox) => sandbox.close()));
});

const read = async (dir: string, path: string): Promise<string | undefined> => await readFile(join(dir, path), "utf8").catch(() => undefined);
const gitDir = (sandbox: CopySandbox, id: string): string => join(sandbox.root, "history/gits", encodeURIComponent(id));

// Everything a repository can be in the middle of.
const busyRepo = async (sandbox: CopySandbox): Promise<string> => {
    const dir = await makeRepo(sandbox, "group/app", {
        "a.ts": "one",
        "b.ts": "two",
        ".gitignore": "node_modules\ndist\n.env\n",
        "run.sh": "#!/bin/sh\n",
    });
    await chmod(join(dir, "run.sh"), 0o755);
    git(dir, "commit", "-qam", "runs");
    git(dir, "tag", "v1");
    git(dir, "switch", "-qc", "feature");
    write(dir, { "feature.ts": "feature" });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "feature");
    git(dir, "switch", "-qc", "agent/helper");
    git(dir, "switch", "-q", "main");
    write(dir, { "a.ts": "stashed" });
    git(dir, "stash");
    git(dir, "gc", "-q");
    write(dir, { "a.ts": "staged" });
    git(dir, "add", "a.ts");
    write(dir, {
        "a.ts": "staged, and more",
        "new/file.ts": "untracked",
        "node_modules/x/index.js": "x",
        "dist/out.js": "out",
        ".env": "TOKEN=hunter2",
        "new/.env.local": "OTHER=hunter3",
    });
    git(dir, "rm", "-q", "b.ts");
    git(dir, "remote", "add", "origin", "https://someone:hunter4@example.com/app.git");
    git(dir, "config", "http.https://example.com/.extraheader", "AUTHORIZATION: basic hunter5");
    return dir;
};

test("it lands with its branches, its stash and what is uncommitted, and without what is a key", async () => {
    const { from, to } = await pair();
    const source = await busyRepo(from);
    const plan = await planned(to, from, false);
    expect(itemOf(plan, "repo:group/app")).toMatchObject({
        kind: "repo",
        label: "group/app",
        detail: "main",
        state: "new",
        recommended: true,
        credentials: true,
        bytes: expect.any(Number),
        changedAt: expect.any(Number),
    });
    // The folder around it holds nothing else.
    expect(plan.items.filter(({ kind }) => kind === "files")).toEqual([]);

    const job = await copied(to, plan, ["repo:group/app"]);
    expect(job.items[0]).toMatchObject({ phase: "done", next: { kind: "add-credential", note: "2 files with keys stayed: .env, new/.env.local" } });
    const dir = join(to.workspace, "group/app");
    expect(await discoverRepos(to.workspace)).toEqual(["group/app"]);
    expect(await read(dir, ".git")).toBe(`gitdir: ${gitDir(to, "group/app")}\n`);
    for (const said of [["status", "--porcelain"], ["log", "--all", "--format=%H %D"], ["stash", "list"], ["diff"], ["diff", "--cached"]]) {
        expect(git(dir, ...said).replace(/^\?\? new\/$/mu, "?? new/file.ts")).toBe(git(source, ...said).replace(/^\?\? new\/$/mu, "?? new/file.ts"));
    }
    expect(git(dir, "status", "--porcelain")).toContain("MM a.ts");
    expect(git(dir, "fsck", "--full")).not.toContain("missing");
    expect((await lstat(join(dir, "run.sh"))).mode & 0o777).toBe(0o755);
    expect((await readdir(dir)).toSorted()).toEqual([".git", ".gitignore", "a.ts", "new", "run.sh"]);
    expect(await readdir(join(dir, "new"))).toEqual(["file.ts"]);
    expect(git(dir, "remote", "get-url", "origin")).toBe("https://example.com/app.git");
    expect(await read(gitDir(to, "group/app"), "config")).not.toContain("hunter");
    expect(await read(gitDir(from, "group/app"), "config")).toContain("hunter5");
    // What was made to read it by is gone at the source.
    expect(await readdir(join(from.root, "history/trash")).catch(() => [])).toEqual([]);
    expect(itemOf(await planned(to, from, false), "repo:group/app")).toMatchObject({ state: "same" });

    await undone(to, job);
    expect(existsSync(join(to.workspace, "group"))).toBe(false);
    expect(existsSync(gitDir(to, "group/app"))).toBe(false);
});

test("with keys it is the whole of it", async () => {
    const { from, to } = await pair();
    await busyRepo(from);
    const job = await copied(to, await planned(to, from), ["repo:group/app"]);
    const dir = join(to.workspace, "group/app");
    expect(job.items[0]?.next).toBeUndefined();
    expect(await read(dir, ".env")).toBe("TOKEN=hunter2");
    expect(await read(dir, "new/.env.local")).toBe("OTHER=hunter3");
    expect(git(dir, "remote", "get-url", "origin")).toBe("https://someone:hunter4@example.com/app.git");
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
});

test("one that differs replaces what is here only by name, and undo brings that back with its history", async () => {
    const { from, to } = await pair();
    await makeRepo(from, "app", { "a.ts": "theirs" });
    const mine = await makeRepo(to, "app", { "a.ts": "mine", ".gitignore": ".env\n" });
    write(mine, { "wip.ts": "wip", ".env": "KEY=mine" });
    const head = git(mine, "rev-parse", "HEAD");
    const plan = await planned(to, from, false);
    expect(itemOf(plan, "repo:app")).toMatchObject({ state: "changed", recommended: false });
    const job = await copied(to, plan, ["repo:app"]);
    expect(await read(mine, "a.ts")).toBe("theirs");
    expect(git(mine, "rev-parse", "HEAD")).not.toBe(head);
    expect(await read(mine, ".env")).toBe("KEY=mine");
    await undone(to, job);
    expect(git(mine, "rev-parse", "HEAD")).toBe(head);
    expect(git(mine, "status", "--porcelain")).toBe("?? wip.ts");
    expect(await read(mine, "a.ts")).toBe("mine");
});

test("what cannot go whole, or would take a checkout from a conversation, says so", async () => {
    const { from, to } = await pair();
    const source = await makeRepo(from, "app", { "a.ts": "a" });
    const target = await makeRepo(to, "app", { "a.ts": "b" });
    git(target, "worktree", "add", "-q", join(to.root, "history/worktrees-x"));
    git(source, "worktree", "add", "-q", join(from.workspace, "linked"));
    const plan = await planned(to, from);
    expect(itemOf(plan, "repo:linked")).toMatchObject({ state: "blocked", reason: "It is a checkout of another repository. Copy that one." });
    expect(itemOf(plan, "repo:app")).toMatchObject({
        state: "blocked",
        reason: "Conversations here work in their own copies of it. Archive them first, then copy it.",
    });
});

test("a repository with no commit yet, and one inside another that git does not track, arrive as they are", async () => {
    const { from, to } = await pair();
    const dir = await makeRepo(from, "outer", { "a.ts": "a" });
    write(dir, { "inner/keep.ts": "keep", "inner/node_modules/x.js": "x", "inner/.env": "K=hunter2" });
    git(join(dir, "inner"), "init", "-q");
    await makeRepo(from, "fresh", {}).catch(() => undefined);
    write(join(from.workspace, "fresh"), { "first.ts": "first" });
    const plan = await planned(to, from, false);
    const job = await copied(to, plan, ["repo:outer", "repo:fresh"]);
    expect(job.items.map(({ phase }) => phase)).toEqual(["done", "done"]);
    expect(await read(join(to.workspace, "fresh"), "first.ts")).toBe("first");
    expect(git(join(to.workspace, "fresh"), "status", "--porcelain")).toBe("?? first.ts");
    expect((await readdir(join(to.workspace, "outer/inner"))).toSorted()).toEqual([".git", "keep.ts"]);
    expect(git(join(to.workspace, "outer/inner"), "status", "--porcelain")).toBe("?? keep.ts");
});
