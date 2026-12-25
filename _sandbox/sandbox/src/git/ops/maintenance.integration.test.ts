import { rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { workspacePaths } from "../../workspace/workspace.js";
import { commit, newRepo, sh, silentLogger, tempDir, write } from "../git.testing.js";
import { runGitMaintenance } from "./maintenance.js";
import type { GitQuietProbe } from "./stale-git-locks.js";

// One pass through real git, answering each maintenance task it asked for, as `<root or folder>: <task>`; `fail` names
// tasks that fail this time.
const passOver = async (work: string, { fail, probe }: { readonly fail?: RegExp; readonly probe?: GitQuietProbe } = {}): Promise<string[]> => {
    const asked: string[] = [];
    const recording: GitRunner = async (dir, args, env) => {
        if (args[0] === "maintenance") {
            const task = `${dir === work ? "root" : dir.slice(work.length + 1)}: ${args.at(-1)?.replace("--task=", "") ?? ""}`;
            asked.push(task);
            if (fail?.test(task) === true) {
                throw new Error("error: task failed");
            }
        }
        return defaultGit(dir, args, env);
    };
    await runGitMaintenance(workspacePaths(work), silentLogger, recording, probe);
    return asked;
};
// ONE TASK PER INVOCATION, in this order: git runs a multi-`--task` command in REVERSE of the order given, which put
// incremental-repack ahead of the loose-objects pass that gives it a pack to index at all.
const all = (repo: string): string[] => ["pack-refs", "commit-graph", "loose-objects", "incremental-repack"].map((task) => `${repo}: ${task}`);

// A workspace root with one nested repo, its git dir out of tree as the daemon keeps it.
const workspace = async (): Promise<{ readonly work: string; readonly gitDir: string }> => {
    const work = await newRepo(await tempDir());
    const gitDir = join(await tempDir(), "intent");
    await newRepo(join(work, "intent"), undefined, gitDir);
    return { work, gitDir };
};

test("a pass reaches the root repo and every nested one, and what fails costs only itself and is run again next time", async () => {
    const { work } = await workspace();
    // Root's every task fails, and one of the nested repo's.
    expect(await passOver(work, { fail: /^root|commit-graph/u })).toEqual([...all("root").slice(0, 3), ...all("intent")]);
    expect(await passOver(work)).toEqual([...all("root"), ...all("intent")]);
    expect(await passOver(work)).toEqual([]);
});

// Asked of a repository with no pack at all, incremental-repack fails on this and every later sweep; a root git finds no
// repository in, or only one above it, failed every task every hour.
test("a repo with no packs is never asked to write a multi-pack-index, and a root that is no repository is never handed to git", async () => {
    const empty = await tempDir();
    expect(await passOver(empty)).toEqual([]);
    await sh(empty, "init", "-q");
    expect(await passOver(empty)).toEqual(all("root").slice(0, 3));
});

test("a repository nothing has written to since its last pass is skipped, until a commit, a branch or an object lands", async () => {
    const work = await newRepo(await tempDir());
    for (const written of [() => commit(work), () => sh(work, "branch", "side"), () => sh(work, "hash-object", "-w", "readme.md")]) {
        await write(work, { "readme.md": `${String(Math.random())}\n` });
        await written();
        expect(await passOver(work)).toEqual(all("root"));
        // git takes and drops objects/maintenance.lock after every fetch that brought nothing, every two minutes: that
        // alone moved the store's folder, and no repository was ever skipped (2026-12-22).
        await sh(work, "maintenance", "run", "--auto", "--quiet");
        await write(work, { ".git/objects/maintenance.lock": "" });
        await rm(join(work, ".git", "objects", "maintenance.lock"));
        expect(await passOver(work)).toEqual([]);
    }
});

// git takes objects/maintenance.lock for every run and skips, silently and exiting 0, while it exists: a lock left by a
// killed run made every later one a no-op nobody saw (2026-10-01 to 10-05 in this sandbox).
test.each([
    { minutes: 11, running: false, removed: true },
    { minutes: 11, running: true, removed: false },
    { minutes: 11, running: undefined, removed: false },
    { minutes: 1, running: false, removed: false },
])("a maintenance.lock $minutes minutes old with git running: $running is removed: $removed, and one left skips that repo alone", async ({ minutes, running, removed }) => {
    const { work, gitDir } = await workspace();
    const lock = join(gitDir, "objects", "maintenance.lock");
    await writeFile(lock, "");
    const at = new Date(Date.now() - minutes * 60_000);
    await utimes(lock, at, at);
    expect(await passOver(work, { probe: { gitRunning: async () => running } })).toEqual([...all("root"), ...(removed ? all("intent") : [])]);
    expect(await Bun.file(lock).exists()).toBe(!removed);
});
