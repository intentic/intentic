import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { changedFiles } from "../changes/changes.js";
import { stageAll } from "../changes/changes-index.js";
import { NotEmbeddedRepository, stopTracking } from "./gitlinks.js";
import { scratchOf } from "../changes/scratch.js";

// GitHub issue #69: a project repository's auto-commit took an embedded checkout as a gitlink, and the Changes panel
// then showed a row for it that Commit all could not clear. Real git throughout: the rows are git's own status records.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const commit = (cwd: string, message: string): Promise<string> => sh(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);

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

// A checkout with one commit of its own at `path` inside `dir`.
const checkout = async (dir: string, path: string): Promise<void> => {
    await put(dir, `${path}/readme.md`, "clone\n");
    await sh(join(dir, path), "init", "-q", "--initial-branch=main");
    await sh(join(dir, path), "add", "-A");
    await commit(join(dir, path), "inner");
};

// The state the issue reports: `vendor/lib` committed as a gitlink nothing declares, `lib` a declared submodule, both
// with edits of their own inside, and `src/app.ts` an ordinary file.
const affectedRepo = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-gitlinks-"));
    tempDirs.push(dir);
    await sh(dir, "init", "-q", "--initial-branch=main");
    await put(dir, "src/app.ts", "export {};\n");
    await checkout(dir, "vendor/lib");
    await checkout(dir, "lib");
    await put(dir, ".gitmodules", `[submodule "lib"]\n\tpath = lib\n\turl = https://example.com/lib.git\n`);
    await exec("git", ["-C", dir, "-c", "advice.addEmbeddedRepo=false", "add", "-A"]);
    await commit(dir, "auto");
    await put(dir, "vendor/lib/readme.md", "edited inside\n");
    await put(dir, "lib/readme.md", "edited inside\n");
    return dir;
};

test("a gitlink row says which kind of repository it is, and an ordinary row says nothing", async () => {
    const dir = await affectedRepo();
    await put(dir, "src/app.ts", "export const x = 1;\n");

    const { staged, unstaged } = await changedFiles(dir);

    expect(staged).toEqual([]);
    expect(unstaged.map(({ path, repository }) => [path, repository])).toEqual([
        ["lib", "submodule"],
        ["src/app.ts", undefined],
        ["vendor/lib", "embedded"],
    ]);
});

test("Commit all cannot clear an embedded repository's row; stopping tracking it does, and its folder stays", async () => {
    const dir = await affectedRepo();
    // What the panel's Commit all stages: the row survives it, as the issue says.
    await stageAll(dir, await scratchOf(dir, { root: false, container: false }));
    expect((await changedFiles(dir)).unstaged.map(({ path }) => path)).toContain("vendor/lib");

    await stopTracking(dir, ["vendor/lib"]);

    const after = await changedFiles(dir);
    expect(after.staged.map(({ path, status, repository }) => ({ path, status, repository }))).toEqual([{ path: "vendor/lib", status: "deleted", repository: "embedded" }]);
    expect(after.unstaged.map(({ path }) => path)).toEqual(["lib", "vendor/lib/"]);
    // The folder is untouched, and from here every stage-everything leaves it out.
    expect(await sh(join(dir, "vendor/lib"), "status", "--porcelain")).toBe("M readme.md");
    const scratch = await scratchOf(dir, { root: false, container: false });
    expect(scratch).toEqual([{ path: "vendor/lib/", reason: "checkout" }]);
    await stageAll(dir, scratch);
    await commit(dir, "stop tracking vendor/lib");
    expect(await sh(dir, "ls-files", "--stage", "--", "vendor")).toBe("");
    expect(await sh(dir, "status", "--porcelain", "--", "vendor")).toBe("?? vendor/");
});

test("stopping tracking refuses a declared submodule or an ordinary file, and leaves the index as it was", async () => {
    const dir = await affectedRepo();
    const before = await sh(dir, "ls-files", "--stage");

    await expect(stopTracking(dir, ["vendor/lib", "lib"])).rejects.toThrow(NotEmbeddedRepository);
    await expect(stopTracking(dir, ["src/app.ts"])).rejects.toThrow("not an embedded repository's gitlink: src/app.ts");
    await expect(stopTracking(dir, ["vendor"])).rejects.toThrow(NotEmbeddedRepository);

    expect(await sh(dir, "ls-files", "--stage")).toBe(before);
});
