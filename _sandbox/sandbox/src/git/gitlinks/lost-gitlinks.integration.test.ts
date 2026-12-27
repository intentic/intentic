import { join } from "node:path";
import { newRepo, sh, tempDir, write } from "../git.testing.js";
import { restoreLostGitlinks, restoreMovedGitlinks } from "./lost-gitlinks.js";

// Pins which submodule deletions on a conversation's branch are put back: only one the branch's own `.gitmodules` still
// declares and nothing took the place of, in one commit on top. And which moved pointers: only one the branch moved itself.

const POINTER = "1".repeat(40);
const declaration = (...paths: string[]): string => paths.map((path) => `[submodule "${path}"]\n\tpath = ${path}\n\turl = https://example.invalid/${path}.git\n`).join("");
const submodules = async (dir: string, ref: string): Promise<string[]> => (await sh(dir, "ls-tree", "-r", ref)).split("\n").filter((row) => row.startsWith("160000 "));

// A repository recording two submodules, and a branch off it that dropped both and then committed what `change` staged.
const dropped = async (change: (dir: string) => Promise<unknown>): Promise<{ dir: string; since: string; tip: string }> => {
    const dir = await newRepo(join(await tempDir(), "repo"), { ".gitmodules": declaration("api", "with space") });
    for (const path of ["api", "with space"]) {
        await sh(dir, "update-index", "--add", "--cacheinfo", `160000,${POINTER},${path}`);
    }
    await sh(dir, "commit", "-q", "-m", "baseline");
    await sh(dir, "checkout", "-q", "-b", "agent/c1");
    await sh(dir, "update-index", "--force-remove", "api", "with space");
    await change(dir);
    await sh(dir, "commit", "-q", "-m", "Agent: put away");
    await sh(dir, "checkout", "-q", "-f", "main");
    return { dir, since: await sh(dir, "rev-parse", "main"), tip: await sh(dir, "rev-parse", "agent/c1") };
};

test.each([
    ["live", "refs/heads/agent/c1"],
    ["where an archive parked it", "refs/agent/c1"],
])("records again each submodule the branch (%s) dropped while declaring it, on top of what it holds", async (_, ref) => {
    const { dir, since, tip } = await dropped(async (repo) => {
        await write(repo, { "work.ts": "work\n" });
        await sh(repo, "add", "work.ts");
    });
    await sh(dir, "branch", "-q", "-D", "agent/c1");
    await sh(dir, "update-ref", ref, tip);

    expect(await restoreLostGitlinks(dir, "agent/c1", since)).toEqual(["api", "with space"]);

    expect(await submodules(dir, ref)).toEqual(await submodules(dir, since));
    expect(await sh(dir, "rev-parse", `${ref}^`)).toBe(tip);
    expect(await sh(dir, "diff", "--name-only", since, ref)).toBe("work.ts");
    expect(await restoreLostGitlinks(dir, "agent/c1", since)).toEqual([]);
});

test("leaves a submodule taken out on purpose, one replaced by files, and a branch that is gone", async () => {
    const { dir, since, tip } = await dropped(async (repo) => {
        await write(repo, { ".gitmodules": declaration("with space"), "with space/index.ts": "vendored\n" });
        await sh(repo, "add", ".gitmodules", "with space/index.ts");
    });
    expect(await restoreLostGitlinks(dir, "agent/c1", since)).toEqual([]);
    expect(await sh(dir, "rev-parse", "agent/c1")).toBe(tip);
    expect(await restoreLostGitlinks(dir, "agent/gone", since)).toEqual([]);

    const without = await dropped((repo) => sh(repo, "rm", "-q", "--cached", ".gitmodules"));
    expect(await restoreLostGitlinks(without.dir, "agent/c1", without.since)).toEqual([]);
});

const point = async (dir: string, sha: string, message: string): Promise<string> => {
    await sh(dir, "update-index", "--add", "--cacheinfo", `160000,${sha.repeat(40)},api`);
    await sh(dir, "commit", "-q", "-m", message);
    return sh(dir, "rev-parse", "HEAD");
};

test("puts back the pointer a branch moved, to its last land or else the commit it stands on, and leaves one the main line moved", async () => {
    const dir = await newRepo(join(await tempDir(), "repo"), { ".gitmodules": declaration("api") });
    const older = await point(dir, "1", "baseline");
    const base = await point(dir, "2", "the main line moves it");
    await sh(dir, "checkout", "-q", "-b", "agent/c1");
    // Last landed before the branch was carried onto `base`: what moved since is the main line's.
    expect(await restoreMovedGitlinks(dir, "agent/c1", { since: older, base })).toEqual([]);

    const landed = await point(dir, "3", "Agent: committed with its work, and landed");
    await point(dir, "4", "Agent: put away");
    await sh(dir, "checkout", "-q", "-f", "main");
    expect(await restoreMovedGitlinks(dir, "agent/c1", { since: landed, base })).toEqual(["api"]);
    expect(await submodules(dir, "agent/c1")).toEqual(await submodules(dir, landed));
    expect(await restoreMovedGitlinks(dir, "agent/c1", { since: older, base })).toEqual(["api"]);
    expect(await submodules(dir, "agent/c1")).toEqual(await submodules(dir, base));
    expect(await restoreMovedGitlinks(dir, "agent/c1", { since: base, base })).toEqual([]);
});
