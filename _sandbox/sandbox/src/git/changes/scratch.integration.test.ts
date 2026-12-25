import { rename, truncate } from "node:fs/promises";
import { join } from "node:path";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { stageAll } from "./changes-index.js";
import { BULK_BYTES, BULK_FILES, OVERSIZED_BYTES, scratchOf, type ScratchScope, scratchScopeOf } from "./scratch.js";

const repo = async (): Promise<string> => newRepo(await tempDir(), { "src/app.ts": "export {};\n", "docs/guide.md": "# guide\n", ".gitignore": "*.secret\n" });

const PROJECT: ScratchScope = { root: false, container: false };
const ROOT: ScratchScope = { root: true, container: false };

// Each scratch entry as `reason path`, and what a stage-everything that leaves them out puts in the index.
const judged = async (dir: string, scope: ScratchScope): Promise<string[]> => (await scratchOf(dir, scope)).map(({ path, reason }) => `${reason} ${path}`);
const stagedWithout = async (dir: string, scope: ScratchScope): Promise<string[]> => {
    await stageAll(dir, await scratchOf(dir, scope));
    return (await sh(dir, "diff", "--cached", "--name-only", "-M")).split("\n");
};
const many = (at: (index: number) => string, content: (index: number) => string): Record<string, string> =>
    Object.fromEntries(Array.from({ length: BULK_FILES + 1 }, (_, index) => [at(index), content(index)]));

test("hidden folders, by-products and oversized files are left out of a stage-everything, counted, and everything else goes in", async () => {
    const dir = await repo();
    await write(dir, {
        ".trun/final.log": "12345",
        ".trun/run.sh": "echo hi\n",
        "packages/tool/index.ts": "export {};\n",
        "packages/tool/.cache/more/deep.json": "{}",
        "src/debug.log": "log",
        "src/feature/trace.LOG": "trace",
        "we[ir]d/f*.log": "glob-shaped",
        "data/dump.json": "",
        // Kept on purpose, or ignored and so never a candidate.
        ".github/workflows/ci.yml": "on: push\n",
        "src/key.secret": "ignored",
        "docs/guide.md": undefined,
    });
    // Sparse: the size is what is judged.
    await truncate(join(dir, "data/dump.json"), OVERSIZED_BYTES + 1);
    expect(await scratchOf(dir, PROJECT)).toEqual([
        { path: ".trun/", reason: "hidden", files: 2, bytes: 13 },
        { path: "data/dump.json", reason: "oversized", files: 1, bytes: OVERSIZED_BYTES + 1 },
        { path: "packages/tool/.cache/", reason: "hidden", files: 1, bytes: 2 },
        { path: "src/debug.log", reason: "byproduct", files: 1, bytes: 3 },
        { path: "src/feature/trace.LOG", reason: "byproduct", files: 1, bytes: 5 },
        { path: "we[ir]d/f*.log", reason: "byproduct", files: 1, bytes: 11 },
    ]);
    expect(await stagedWithout(dir, PROJECT)).toEqual([".github/workflows/ci.yml", "docs/guide.md", "packages/tool/index.ts"]);
});

test("an untracked environment file is left out wherever it sits; a template, and a tracked one, are work", async () => {
    const dir = await repo();
    await commit(dir, { ".env.production": "TRACKED=1\n" });
    const key = "API_KEY=abc\n";
    await write(dir, { ".env.production": "TRACKED=2\n", ".env": key, "app/.env.local": key, "services/api/.ENV": key, "services/api/index.ts": "export {};\n" });
    await write(dir, { ".env.example": "", ".env.sample": "", ".env.template": "", ".env.local.dist": "" });
    expect(await judged(dir, PROJECT)).toEqual(["secrets .env", "secrets app/.env.local", "secrets services/api/.ENV"]);
    expect(await stagedWithout(dir, PROJECT)).toEqual([".env.example", ".env.local.dist", ".env.production", ".env.sample", ".env.template", "services/api/index.ts"]);
});

// GitHub issue #69: `add -A` committed a project's embedded repository as a gitlink, which no clone can fill and no
// commit can clear once the checkout holds edits of its own.
test("a checkout inside a repo is scratch wherever it sits, unless the project's .gitmodules declares it", async () => {
    const dir = await repo();
    for (const nested of ["vendor/lib", "vendor/other", "src/tool"]) {
        await newRepo(join(dir, nested));
    }
    await write(dir, { "src/feature.ts": "export {};\n", "vendor/notes.md": "keep me\n" });
    expect(await scratchOf(dir, PROJECT)).toEqual(["src/tool/", "vendor/lib/", "vendor/other/"].map((path) => ({ path, reason: "checkout" })));
    expect(await stagedWithout(dir, PROJECT)).toEqual(["src/feature.ts", "vendor/notes.md"]);

    await write(dir, { ".gitmodules": `[submodule "lib"]\n\tpath = vendor/lib\n\turl = https://example.com/lib.git\n` });
    expect(await judged(dir, PROJECT)).toEqual(["checkout src/tool/", "checkout vendor/other/"]);
    // The workspace's own repo records no other repository, declared or not.
    expect(await judged(dir, ROOT)).toEqual(["checkout src/tool/", "checkout vendor/lib/", "checkout vendor/other/"]);
});

// A dotfile configures the project it sits in, and a workspace root holding repositories is not one.
test("at a workspace root holding repositories, a new dotfile at the top is scratch and visible files are work", async () => {
    const dir = await repo();
    await write(dir, { ".task-ps.txt": "scratch", ".mcp.json": "{}", "report.md": "# the answer\n", "bench/run.py": "print()\n" });
    expect(await scratchScopeOf("root", dir)).toEqual({ root: true, container: false, bulk: false });
    expect(await judged(dir, PROJECT)).toEqual([]);

    await newRepo(join(dir, "app"));
    expect(await judged(dir, await scratchScopeOf("root", dir))).toEqual(["root .task-ps.txt", "checkout app/"]);
    // Only a repo's own place in the workspace is the main tree, where a bulk folder is left out.
    expect(await scratchScopeOf("app", dir, join(dir, "app"))).toEqual({ root: false, container: false, bulk: true });
    expect((await scratchScopeOf("app", dir, join(dir, "..", "worktrees", "c1", "app"))).bulk).toBe(false);
});

test("in the main tree a new folder of more files or bytes than a person writes is scratch whole, beside an unrelated deletion too", async () => {
    const dir = await repo();
    // Build output an ignore rule stopped hiding, one by-product swallowed with it, and a few heavy files, sparse here.
    await write(dir, { ...many((index) => `old-web/www/m${index}.imodel`, () => "x"), "old-web/www/build.log": "log", "renders/a.exr": "", "renders/b.exr": "" });
    for (const heavy of ["renders/a.exr", "renders/b.exr"]) {
        await truncate(join(dir, heavy), BULK_BYTES / 2 + 1);
    }
    await write(dir, { "src/feature.ts": "export {};\n", "docs/guide.md": undefined });
    // A conversation's copy carries its big folders as its work.
    expect(await judged(dir, PROJECT)).toEqual(["byproduct old-web/www/build.log", "oversized renders/a.exr", "oversized renders/b.exr"]);
    expect(await scratchOf(dir, { ...PROJECT, bulk: true })).toEqual([
        { path: "old-web/", reason: "bulk", files: BULK_FILES + 2, bytes: BULK_FILES + 1 + 3 },
        { path: "renders/", reason: "bulk", files: 2, bytes: BULK_BYTES + 2 },
    ]);
    expect(await stagedWithout(dir, { ...PROJECT, bulk: true })).toEqual(["docs/guide.md", "src/feature.ts"]);
});

// GitHub issue #76: a conversation moved a 5,900-file folder to the top level, and the save after its land committed the
// old folder's deletion while leaving the new one out as bulk, offering it for Delete as the only copy of that code.
test("a folder moved past the bulk size is work, staged with its deletion, and a new folder inside it still is not", async () => {
    const dir = await repo();
    await commit(dir, many((index) => `a/x/src/m${index}.rs`, (index) => `fn m${index}() {}\n`));
    await rename(join(dir, "a/x"), join(dir, "x"));
    await write(dir, { ...many((index) => `x/vendor/v${index}.js`, () => "v"), "x/.gitignore": "/target\n", "x/target/o.o": "o" });
    const scope = { ...PROJECT, bulk: true };
    expect(await judged(dir, scope)).toEqual(["bulk x/vendor/"]);
    const staged = await stagedWithout(dir, scope);
    expect(staged).toHaveLength(BULK_FILES + 2);
    expect(staged.filter((path) => !path.startsWith("x/src/"))).toEqual(["x/.gitignore"]);
    expect(await sh(dir, "diff", "--name-only", "--", "a")).toBe("");
});

test("a hidden folder stays scratch once one file in it is staged, and is the project's own once a commit holds it", async () => {
    const dir = await repo();
    await write(dir, { ".venv/pyvenv.cfg": "home\n", ".venv/lib/pkg/mod0.py": "0\n", ".venv/lib/pkg/mod1.py": "1\n", ".venv/lib/other/mod.py": "2\n" });
    expect(await judged(dir, PROJECT)).toEqual(["hidden .venv/"]);
    // Git now lists the rest one by one instead of as the collapsed `.venv/`, which used to dissolve the rule.
    await sh(dir, "add", ".venv/lib/pkg/mod0.py");
    expect(await judged(dir, PROJECT)).toEqual(["hidden .venv/"]);

    // Taken for scratch, its exclude pathspec would also keep the tracked edit out of the stage.
    await sh(dir, "commit", "-qm", "the project's own now");
    await write(dir, { ".venv/lib/pkg/mod0.py": "edited\n" });
    expect(await judged(dir, PROJECT)).toEqual([]);
    expect(await stagedWithout(dir, PROJECT)).toEqual([".venv/lib/other/mod.py", ".venv/lib/pkg/mod0.py", ".venv/lib/pkg/mod1.py", ".venv/pyvenv.cfg"]);
});
