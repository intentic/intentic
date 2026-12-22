import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { restoreLostGitlinks } from "./lost-gitlinks.js";

// Pins which submodule deletions on a conversation's branch are put back: only one the branch's own `.gitmodules` still
// declares and nothing took the place of, in one commit on top. Real git in a temp repo.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const commit = async (cwd: string, message: string): Promise<string> => {
    await sh(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
    return sh(cwd, "rev-parse", "HEAD");
};

const POINTER = "1".repeat(40);
const declaration = (...paths: string[]): string => paths.map((path) => `[submodule "${path}"]\n\tpath = ${path}\n\turl = https://example.invalid/${path}.git\n`).join("");

let dir: string;
let since: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "intentic-lost-gitlinks-"));
    await sh(dir, "init", "-q", "--initial-branch=main");
    await writeFile(join(dir, ".gitmodules"), declaration("api", "with space"));
    await sh(dir, "add", ".gitmodules");
    for (const path of ["api", "with space"]) {
        await sh(dir, "update-index", "--add", "--cacheinfo", `160000,${POINTER},${path}`);
    }
    since = await commit(dir, "baseline");
    await sh(dir, "checkout", "-q", "-b", "agent/c1");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const gitlinksAt = async (ref: string): Promise<string[]> => (await sh(dir, "ls-tree", "-r", ref)).split("\n").filter((row) => row.startsWith("160000 "));

test("records again each submodule the branch dropped while declaring it, on top of what it holds", async () => {
    await sh(dir, "update-index", "--force-remove", "api", "with space");
    await writeFile(join(dir, "work.ts"), "work\n");
    await sh(dir, "add", "work.ts");
    const tip = await commit(dir, "Agent: put away");
    await sh(dir, "checkout", "-q", "main");

    expect(await restoreLostGitlinks(dir, "agent/c1", since)).toEqual(["api", "with space"]);

    expect(await gitlinksAt("agent/c1")).toEqual(await gitlinksAt(since));
    expect(await sh(dir, "rev-parse", "agent/c1^")).toBe(tip);
    expect(await sh(dir, "diff", "--name-only", since, "agent/c1")).toBe("work.ts");
    expect(await restoreLostGitlinks(dir, "agent/c1", since)).toEqual([]);
});

test("finds the branch where an archive parked it", async () => {
    await sh(dir, "update-index", "--force-remove", "api");
    const tip = await commit(dir, "Agent: put away");
    await sh(dir, "checkout", "-q", "main");
    await sh(dir, "update-ref", "refs/agent/c1", tip);
    await sh(dir, "branch", "-q", "-D", "agent/c1");

    expect(await restoreLostGitlinks(dir, "agent/c1", since)).toEqual(["api"]);
    expect(await gitlinksAt("refs/agent/c1")).toEqual(await gitlinksAt(since));
});

test("leaves a submodule taken out on purpose, one replaced by files, and a branch that is gone", async () => {
    await sh(dir, "update-index", "--force-remove", "api", "with space");
    await writeFile(join(dir, ".gitmodules"), declaration("with space"));
    await mkdir(join(dir, "with space"));
    await writeFile(join(dir, "with space", "index.ts"), "vendored\n");
    await sh(dir, "add", ".gitmodules", "with space/index.ts");
    const tip = await commit(dir, "vendored one, dropped the other");
    await sh(dir, "checkout", "-q", "main");

    expect(await restoreLostGitlinks(dir, "agent/c1", since)).toEqual([]);
    expect(await sh(dir, "rev-parse", "agent/c1")).toBe(tip);
    expect(await restoreLostGitlinks(dir, "agent/gone", since)).toEqual([]);

    await sh(dir, "checkout", "-q", "agent/c1");
    await sh(dir, "rm", "-q", "--cached", ".gitmodules");
    await commit(dir, "no submodules at all");
    expect(await restoreLostGitlinks(dir, "agent/c1", since)).toEqual([]);
});
