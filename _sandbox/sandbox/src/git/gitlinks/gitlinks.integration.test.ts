import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { changedFiles } from "../changes/changes.js";
import { stageAll, stagePaths } from "../changes/changes-index.js";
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
    // A declared submodule is listed once its checkout moves off the recorded commit; edits alone are its own section's.
    await sh(join(dir, "lib"), "add", "-A");
    await commit(join(dir, "lib"), "inner edit");

    const { staged, unstaged } = await changedFiles(dir);

    expect(staged).toEqual([]);
    expect(unstaged.map(({ path, repository }) => [path, repository])).toEqual([
        ["lib", "submodule"],
        ["src/app.ts", undefined],
        ["vendor/lib", "embedded"],
    ]);
});

test("Commit all stops tracking an embedded repository's gitlink, its folder and edits kept, and a declared submodule stays recorded", async () => {
    const dir = await affectedRepo();
    // What the panel's Commit all stages: before, the row survived it, as the issue says; now the pointer leaves.
    await stageAll(dir, await scratchOf(dir, { root: false, container: false }));

    const after = await changedFiles(dir);
    expect(after.staged.map(({ path, status, repository }) => ({ path, status, repository }))).toEqual([{ path: "vendor/lib", status: "deleted", repository: "embedded" }]);
    expect(after.unstaged.map(({ path }) => path)).toEqual(["vendor/lib/"]);
    expect(await sh(join(dir, "vendor/lib"), "status", "--porcelain")).toBe("M readme.md");
    await commit(dir, "commit all");
    expect(await sh(dir, "ls-files", "--stage", "--", "vendor")).toBe("");
    expect(await sh(dir, "ls-files", "--stage", "--", "lib")).toMatch(/^160000 /);

    // From here the folder is a checkout of its own, which every stage-everything leaves out.
    await put(dir, "vendor/lib/readme.md", "edited again\n");
    const scratch = await scratchOf(dir, { root: false, container: false });
    expect(scratch).toEqual([{ path: "vendor/lib/", reason: "checkout" }]);
    await stageAll(dir, scratch);
    expect(await sh(dir, "ls-files", "--stage", "--", "vendor")).toBe("");
    expect(await sh(dir, "status", "--porcelain", "--", "vendor")).toBe("?? vendor/");
});

test("stopping tracking an embedded repository's gitlink leaves its folder as it is, and Commit all then keeps it out", async () => {
    const dir = await affectedRepo();

    await stopTracking(dir, ["vendor/lib"]);

    const after = await changedFiles(dir);
    expect(after.staged.map(({ path, status, repository }) => ({ path, status, repository }))).toEqual([{ path: "vendor/lib", status: "deleted", repository: "embedded" }]);
    expect(after.unstaged.map(({ path }) => path)).toEqual(["vendor/lib/"]);
    // The folder is untouched, and from here every stage-everything leaves it out.
    expect(await sh(join(dir, "vendor/lib"), "status", "--porcelain")).toBe("M readme.md");
    const scratch = await scratchOf(dir, { root: false, container: false });
    expect(scratch).toEqual([{ path: "vendor/lib/", reason: "checkout" }]);
    await stageAll(dir, scratch);
    await commit(dir, "stop tracking vendor/lib");
    expect(await sh(dir, "ls-files", "--stage", "--", "vendor")).toBe("");
    expect(await sh(dir, "status", "--porcelain", "--", "vendor")).toBe("?? vendor/");
});

test("staging an embedded repository's row by its path stops tracking it, in a private index as in the repo's own", async () => {
    const dir = await affectedRepo();

    await stagePaths(dir, ["vendor/lib", "src/app.ts"]);
    expect((await changedFiles(dir)).staged.map(({ path, status }) => [path, status])).toEqual([["vendor/lib", "deleted"]]);

    await sh(dir, "reset", "-q", "--", "vendor/lib");
    const index = join(await mkdtemp(join(tmpdir(), "intentic-gitlinks-index-")), "index");
    tempDirs.push(dirname(index));
    await exec("git", ["-C", dir, "read-tree", "HEAD"], { env: { ...process.env, GIT_INDEX_FILE: index } });
    await stagePaths(dir, ["vendor/lib"], undefined, { GIT_INDEX_FILE: index });
    expect((await exec("git", ["-C", dir, "ls-files", "--stage", "--", "vendor"], { env: { ...process.env, GIT_INDEX_FILE: index } })).stdout).toBe("");
    expect(await sh(dir, "ls-files", "--stage", "--", "vendor")).toMatch(/^160000 /);
});

test("a gitlink whose folder holds no checkout, as in a conversation's copy of the repository, stays recorded", async () => {
    const dir = await affectedRepo();
    await rm(join(dir, "vendor/lib"), { recursive: true });
    await mkdir(join(dir, "vendor/lib"));

    await stageAll(dir, await scratchOf(dir, { root: false, container: false }));

    expect(await sh(dir, "ls-files", "--stage", "--", "vendor")).toMatch(/^160000 /);
    expect((await changedFiles(dir)).staged).toEqual([]);
});

test("stopping tracking refuses a declared submodule or an ordinary file, and leaves the index as it was", async () => {
    const dir = await affectedRepo();
    const before = await sh(dir, "ls-files", "--stage");

    await expect(stopTracking(dir, ["vendor/lib", "lib"])).rejects.toThrow(NotEmbeddedRepository);
    await expect(stopTracking(dir, ["src/app.ts"])).rejects.toThrow("not an embedded repository's gitlink: src/app.ts");
    await expect(stopTracking(dir, ["vendor"])).rejects.toThrow(NotEmbeddedRepository);

    expect(await sh(dir, "ls-files", "--stage")).toBe(before);
});
