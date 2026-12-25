import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { changedFiles } from "../changes/changes.js";
import { stageAll, stagePaths } from "../changes/changes-index.js";
import { scratchOf } from "../changes/scratch.js";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { withPrivateIndex } from "../git.js";
import { NotEmbeddedRepository, stopTracking } from "./gitlinks.js";

// GitHub issue #69: a project repository's auto-commit took an embedded checkout as a gitlink, and the Changes panel
// then showed a row for it that Commit all could not clear. Real git throughout: the rows are git's own status records.

// The state the issue reports: `vendor/lib` committed as a gitlink nothing declares, `lib` a declared submodule, both
// with edits of their own inside, and `src/app.ts` an ordinary file.
const affectedRepo = async (): Promise<string> => {
    const dir = await tempDir();
    await newRepo(join(dir, "vendor/lib"));
    await newRepo(join(dir, "lib"));
    await newRepo(dir, { "src/app.ts": "export {};\n", ".gitmodules": `[submodule "lib"]\n\tpath = lib\n\turl = https://example.com/lib.git\n` });
    await write(dir, { "vendor/lib/readme.md": "edited inside\n", "lib/readme.md": "edited inside\n" });
    return dir;
};
const stageEverything = async (dir: string): Promise<void> => stageAll(dir, await scratchOf(dir, { root: false, container: false }));
const recorded = (dir: string, path: string): Promise<string> => sh(dir, "ls-files", "--stage", "--", path);

test("a gitlink row says which kind of repository it is, and an ordinary row says nothing", async () => {
    const dir = await affectedRepo();
    await write(dir, { "src/app.ts": "export const x = 1;\n" });
    // A declared submodule is listed once its checkout moves off the recorded commit; edits alone are its own section's.
    await commit(join(dir, "lib"));

    const { staged, unstaged } = await changedFiles(dir);

    expect(staged).toEqual([]);
    expect(unstaged.map(({ path, repository }) => [path, repository])).toEqual([
        ["lib", "submodule"],
        ["src/app.ts", undefined],
        ["vendor/lib", "embedded"],
    ]);
});

test.each([
    ["Commit all", stageEverything],
    ["Stop tracking", (dir: string) => stopTracking(dir, ["vendor/lib"])],
])("%s stops tracking an embedded repository's gitlink for good, its folder and edits kept, and a declared submodule stays recorded", async (_, untrack) => {
    const dir = await affectedRepo();

    await untrack(dir);

    const { staged, unstaged } = await changedFiles(dir);
    expect(staged.map(({ path, status, repository }) => ({ path, status, repository }))).toEqual([{ path: "vendor/lib", status: "deleted", repository: "embedded" }]);
    expect(unstaged.map(({ path }) => path)).toEqual(["vendor/lib/"]);
    expect(await sh(join(dir, "vendor/lib"), "status", "--porcelain")).toBe("M readme.md");
    await sh(dir, "commit", "-q", "-m", "stop tracking vendor/lib");
    // From here the folder is a checkout of its own, which every stage-everything leaves out.
    await stageEverything(dir);
    expect(await sh(dir, "status", "--porcelain")).toBe("M lib\n?? vendor/");
    expect(await recorded(dir, "lib")).toMatch(/^160000 /);
});

test("staging an embedded repository's row by its path stops tracking it, in a private index as in the repo's own", async () => {
    const dir = await affectedRepo();
    await withPrivateIndex(async (env) => {
        await stagePaths(dir, ["vendor/lib"], undefined, env);
        expect(await recorded(dir, "vendor")).toMatch(/^160000 /);
    });

    await stagePaths(dir, ["vendor/lib", "src/app.ts"]);
    expect((await changedFiles(dir)).staged.map(({ path, status }) => [path, status])).toEqual([["vendor/lib", "deleted"]]);
});

test("a gitlink whose folder holds no checkout, as in a conversation's copy of the repository, stays recorded", async () => {
    const dir = await affectedRepo();
    await rm(join(dir, "vendor/lib"), { recursive: true });
    await mkdir(join(dir, "vendor/lib"));

    await stageEverything(dir);

    expect((await changedFiles(dir)).staged).toEqual([]);
});

test.each([[["vendor/lib", "lib"]], [["src/app.ts"]], [["vendor"]]])("stopping tracking %j, not all embedded gitlinks, is refused with the index as it was", async (paths) => {
    const dir = await affectedRepo();
    await expect(stopTracking(dir, paths)).rejects.toThrow(NotEmbeddedRepository);
    expect(await sh(dir, "diff", "--cached", "--name-only")).toBe("");
});
