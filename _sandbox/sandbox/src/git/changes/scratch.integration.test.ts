import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { BULK_BYTES, BULK_FILES, OVERSIZED_BYTES, scratchOf, scratchScopeOf, withScratchExcluded } from "./scratch.js";

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

// A committed repo holding `src/app.ts`, `docs/guide.md` and a `.gitignore` that ignores `*.secret`.
const tempRepo = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-scratch-"));
    tempDirs.push(dir);
    await sh(dir, "init", "-q", "--initial-branch=main");
    await put(dir, "src/app.ts", "export {};\n");
    await put(dir, "docs/guide.md", "# guide\n");
    await put(dir, ".gitignore", "*.secret\n");
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
    return dir;
};

const put = async (dir: string, path: string, content: string): Promise<void> => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
};

const PROJECT = { root: false, container: false } as const;
const ROOT = { root: true, container: false } as const;
const WORKSPACE = { root: true, container: true } as const;

test("a new hidden directory is scratch whole, counted, whatever it is called", async () => {
    const dir = await tempRepo();
    await put(dir, ".trun/final.log", "12345");
    await put(dir, ".trun/run.sh", "echo hi\n");
    await put(dir, ".agent-htw8/probe.test.ts", "x");

    expect(await scratchOf(dir, PROJECT)).toEqual([
        { path: ".agent-htw8/", reason: "hidden", files: 1, bytes: 1 },
        { path: ".trun/", reason: "hidden", files: 2, bytes: 13 },
    ]);
});

test("a hidden directory a project keeps on purpose is carried", async () => {
    const dir = await tempRepo();
    await put(dir, ".github/workflows/ci.yml", "on: push\n");
    await put(dir, ".changeset/brave-owls.md", "---\n---\n");

    expect(await scratchOf(dir, PROJECT)).toEqual([]);
});

test("by-products are scratch one by one, in old directories and new ones alike", async () => {
    const dir = await tempRepo();
    await put(dir, "src/debug.log", "log");
    await put(dir, "src/app.ts.orig", "old");
    await put(dir, "src/feature/index.ts", "export {};\n");
    await put(dir, "src/feature/trace.LOG", "trace");
    await put(dir, "src/.DS_Store", "");

    expect((await scratchOf(dir, PROJECT)).map(({ path, reason }) => [path, reason])).toEqual([
        ["src/.DS_Store", "byproduct"],
        ["src/app.ts.orig", "byproduct"],
        ["src/debug.log", "byproduct"],
        ["src/feature/trace.LOG", "byproduct"],
    ]);
});

test("a hidden directory inside a new one is scratch, and the new one's other files are carried", async () => {
    const dir = await tempRepo();
    await put(dir, "packages/tool/index.ts", "export {};\n");
    await put(dir, "packages/tool/.cache/state.json", "{}");
    await put(dir, "packages/tool/.cache/more/deep.json", "{}");

    expect(await scratchOf(dir, PROJECT)).toEqual([{ path: "packages/tool/.cache/", reason: "hidden", files: 2, bytes: 4 }]);
});

test("a checkout of its own is scratch in the workspace's root repo, and not walked", async () => {
    const dir = await tempRepo();
    await put(dir, "vendor/notes.md", "keep me\n");
    await put(dir, "vendor/lib/readme.md", "clone\n");
    await sh(join(dir, "vendor/lib"), "init", "-q");

    expect(await scratchOf(dir, ROOT)).toEqual([{ path: "vendor/lib/", reason: "checkout" }]);
});

// GitHub issue #69: `add -A` committed a project's embedded repository as a gitlink, which no clone can fill and no
// commit can clear once the checkout holds edits of its own.
test("a checkout inside a project repo is scratch too, wherever it sits, and a stage-everything leaves it", async () => {
    const dir = await tempRepo();
    await put(dir, "vendor/lib/readme.md", "clone\n");
    await sh(join(dir, "vendor/lib"), "init", "-q");
    await sh(join(dir, "vendor/lib"), "add", "-A");
    await sh(join(dir, "vendor/lib"), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "lib");
    // One beside the project's tracked files, listed as its own row rather than inside a wholly new folder.
    await put(dir, "src/tool/readme.md", "clone\n");
    await sh(join(dir, "src/tool"), "init", "-q");
    await put(dir, "src/feature.ts", "export {};\n");

    const scratch = await scratchOf(dir, PROJECT);
    expect(scratch).toEqual([
        { path: "src/tool/", reason: "checkout" },
        { path: "vendor/lib/", reason: "checkout" },
    ]);
    await withScratchExcluded(scratch, (pathspecArgs) => exec("git", ["-C", dir, "add", "-A", ...pathspecArgs]));
    expect(await sh(dir, "ls-files", "--stage", "--", "vendor", "src/tool")).toBe("");
    expect(await sh(dir, "diff", "--cached", "--name-only")).toBe("src/feature.ts");
});

test("a checkout its project's .gitmodules declares is the owner's submodule, and carried", async () => {
    const dir = await tempRepo();
    await put(dir, "vendor/lib/readme.md", "clone\n");
    await sh(join(dir, "vendor/lib"), "init", "-q");
    await put(dir, "vendor/other/readme.md", "clone\n");
    await sh(join(dir, "vendor/other"), "init", "-q");
    await put(dir, ".gitmodules", `[submodule "lib"]\n\tpath = vendor/lib\n\turl = https://example.com/lib.git\n`);

    expect(await scratchOf(dir, PROJECT)).toEqual([{ path: "vendor/other/", reason: "checkout" }]);
    // The workspace's own repo records no other repository, declared or not.
    expect((await scratchOf(dir, ROOT)).map(({ path }) => path)).toEqual(["vendor/lib/", "vendor/other/"]);
});

test("a new file past the size source reaches is scratch", async () => {
    const dir = await tempRepo();
    await put(dir, "data/dump.json", "");
    // Sparse: the size is what is judged, and a real 50 MiB write would cost the suite for nothing.
    await truncate(join(dir, "data/dump.json"), OVERSIZED_BYTES + 1);
    await put(dir, "data/small.json", "{}");

    expect(await scratchOf(dir, PROJECT)).toEqual([{ path: "data/dump.json", reason: "oversized", files: 1, bytes: OVERSIZED_BYTES + 1 }]);
});

test("an untracked environment file is left out of every stage-everything; a template, and a tracked one, are work", async () => {
    const dir = await tempRepo();
    await put(dir, ".env.production", "TRACKED=1\n");
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "tracked env");
    await put(dir, ".env.production", "TRACKED=2\n");
    await put(dir, ".env", "API_KEY=abc\n");
    await put(dir, "app/.env.local", "API_KEY=abc\n");
    await put(dir, "services/api/.ENV", "API_KEY=abc\n");
    await put(dir, "services/api/index.ts", "export {};\n");
    for (const template of [".env.example", ".env.sample", ".env.template", ".env.dist"]) {
        await put(dir, template, "API_KEY=\n");
    }

    const scratch = await scratchOf(dir, PROJECT);
    expect(scratch.map(({ path, reason }) => [path, reason])).toEqual([
        [".env", "secrets"],
        ["app/.env.local", "secrets"],
        ["services/api/.ENV", "secrets"],
    ]);

    await withScratchExcluded(scratch, (pathspecArgs) => sh(dir, "add", "-A", ...pathspecArgs));
    expect((await sh(dir, "diff", "--cached", "--name-only")).split("\n")).toEqual([
        ".env.dist",
        ".env.example",
        ".env.production",
        ".env.sample",
        ".env.template",
        "services/api/index.ts",
    ]);
});

test("staged paths are somebody's decision and ignored paths were never candidates", async () => {
    const dir = await tempRepo();
    await put(dir, ".keep/wanted.log", "yes");
    await sh(dir, "add", ".keep/wanted.log");
    await put(dir, "src/key.secret", "ignored");

    expect(await scratchOf(dir, PROJECT)).toEqual([]);
});

// A dotfile configures the project it sits in, and a workspace root holding repositories is not one.
test("at a workspace root holding repositories, a new dotfile at the top is scratch and visible files are work", async () => {
    const dir = await tempRepo();
    await put(dir, ".task-ps.txt", "scratch");
    await put(dir, ".mcp.json", "{}");
    await put(dir, "report.md", "# the answer\n");
    await put(dir, "bench/run.py", "print()\n");
    await put(dir, ".claude/skills/one/SKILL.md", "---\n---\n");

    expect((await scratchOf(dir, WORKSPACE)).map(({ path, reason }) => [path, reason])).toEqual([[".task-ps.txt", "root"]]);
    expect(await scratchOf(dir, PROJECT)).toEqual([]);
});

test("a workspace root is a container only while it holds a repository, and only the root repo is one", async () => {
    const dir = await tempRepo();
    expect(await scratchScopeOf("root", dir)).toEqual({ root: true, container: false, bulk: false });

    await mkdir(join(dir, "app"), { recursive: true });
    await sh(join(dir, "app"), "init", "-q");

    expect(await scratchScopeOf("root", dir)).toEqual({ root: true, container: true, bulk: false });
    expect(await scratchScopeOf("app", dir)).toEqual({ root: false, container: false, bulk: false });
    // Only the repo's own place in the workspace is the main tree, where a bulk folder is left out.
    expect((await scratchScopeOf("app", dir, join(dir, "app"))).bulk).toBe(true);
    expect((await scratchScopeOf("app", dir, join(dir, "..", "worktrees", "c1", "app"))).bulk).toBe(false);
});

test("in the main tree, a new folder of more files or bytes than a person writes is scratch whole, as one row, and a stage-everything leaves it", async () => {
    const dir = await tempRepo();
    // Build output an ignore rule stopped hiding: thousands of small files, one of them a by-product it swallows.
    await Promise.all(Array.from({ length: BULK_FILES + 1 }, (_, index) => put(dir, `old-web/www/assets/m${index}.imodel`, "x")));
    await put(dir, "old-web/www/build.log", "log");
    // A few files heavier than BULK_BYTES between them, sparse so the suite writes nothing.
    await put(dir, "renders/a.exr", "");
    await truncate(join(dir, "renders/a.exr"), BULK_BYTES / 2 + 1);
    await put(dir, "renders/b.exr", "");
    await truncate(join(dir, "renders/b.exr"), BULK_BYTES / 2 + 1);
    await put(dir, "src/feature.ts", "export {};\n");

    // A conversation's copy carries its big folders as its work.
    expect((await scratchOf(dir, PROJECT)).map(({ path, reason }) => [path, reason])).toEqual([
        ["old-web/www/build.log", "byproduct"],
        ["renders/a.exr", "oversized"],
        ["renders/b.exr", "oversized"],
    ]);
    const scratch = await scratchOf(dir, { ...PROJECT, bulk: true });
    expect(scratch).toEqual([
        { path: "old-web/", reason: "bulk", files: BULK_FILES + 2, bytes: BULK_FILES + 1 + 3 },
        { path: "renders/", reason: "bulk", files: 2, bytes: BULK_BYTES + 2 },
    ]);
    await withScratchExcluded(scratch, (pathspecArgs) => exec("git", ["-C", dir, "add", "-A", ...pathspecArgs]));
    expect(await sh(dir, "diff", "--cached", "--name-only")).toBe("src/feature.ts");
});

// GitHub issue #76: a conversation moved a 5,900-file folder to the top level, and the save after its land committed the
// old folder's deletion while leaving the new one out as bulk, offering it for Delete as the only copy of that code.
test("a folder moved past the bulk size is work, not scratch: its deletion is never staged without it", async () => {
    const dir = await tempRepo();
    await Promise.all(Array.from({ length: BULK_FILES + 1 }, (_, index) => put(dir, `a/games/x/src/m${index}.rs`, `fn m${index}() {}\n`)));
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "x");
    await rename(join(dir, "a/games/x"), join(dir, "x"));
    // Its build output, ignored by its own rules, and a wholly new folder inside it still past the size.
    await put(dir, "x/.gitignore", "/target\n");
    await Promise.all(Array.from({ length: 20 }, (_, index) => put(dir, `x/target/o${index}.o`, "o")));
    await Promise.all(Array.from({ length: BULK_FILES + 1 }, (_, index) => put(dir, `x/vendor/v${index}.js`, "v")));

    const scratch = await scratchOf(dir, { ...PROJECT, bulk: true });
    expect(scratch.map(({ path, reason }) => [path, reason])).toEqual([["x/vendor/", "bulk"]]);
    await withScratchExcluded(scratch, (pathspecArgs) => exec("git", ["-C", dir, "add", "-A", ...pathspecArgs]));
    const staged = (await sh(dir, "diff", "--cached", "--name-only", "-M")).split("\n");
    expect(staged).toContain("x/src/m0.rs");
    expect(staged).toContain("x/.gitignore");
    expect(staged.filter((path) => path.startsWith("x/vendor/") || path.startsWith("x/target/"))).toEqual([]);
    // Staged as the move it is: the deletion goes in with its new place, nothing of the old folder left behind.
    expect(await sh(dir, "diff", "--name-only", "--", "a")).toBe("");
    expect(staged).toHaveLength(BULK_FILES + 2);
});

test("a wholly new folder past the bulk size stays scratch beside an unrelated deletion", async () => {
    const dir = await tempRepo();
    await put(dir, "old/readme.md", "old\n");
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "old");
    await rm(join(dir, "old"), { recursive: true });
    await Promise.all(Array.from({ length: BULK_FILES + 1 }, (_, index) => put(dir, `out/m${index}.js`, "x")));

    expect((await scratchOf(dir, { ...PROJECT, bulk: true })).map(({ path, reason }) => [path, reason])).toEqual([["out/", "bulk"]]);
});

test("a stage-everything with the scratch excluded never stages it, and stages the rest, deletions included", async () => {
    const dir = await tempRepo();
    await put(dir, ".trun/x.log", "log");
    await put(dir, "we[ir]d/f*.log", "glob-shaped");
    await put(dir, "src/feature.ts", "export {};\n");
    await rm(join(dir, "docs/guide.md"));
    const scratch = await scratchOf(dir, PROJECT);

    await withScratchExcluded(scratch, (pathspecArgs) => exec("git", ["-C", dir, "add", "-A", ...pathspecArgs]));

    expect(await sh(dir, "status", "--porcelain", "-uall")).toBe(
        ["D  docs/guide.md", "A  src/feature.ts", "?? .trun/x.log", "?? we[ir]d/f*.log"].join("\n"),
    );
});

// Regression: staging one file under a hidden dir (`.venv/`) used to dissolve the scratch exemption for the whole dir,
// because the collapsed listing no longer showed `.venv/` as a single row — the old code only checked the outermost
// ancestor. With `hiddenAncestorsOf` checking every hidden ancestor of each path, the rest of `.venv/` stays scratch.
test("staging one file under a hidden dir does not dissolve the scratch exemption for its siblings", async () => {
    const dir = await tempRepo();
    await put(dir, ".venv/pyvenv.cfg", "home = /usr/bin\n");
    await put(dir, ".venv/lib/python3.12/site-packages/pkg/mod0.py", "# mod0\n");
    await put(dir, ".venv/lib/python3.12/site-packages/pkg/mod1.py", "# mod1\n");
    await put(dir, ".venv/lib/python3.12/site-packages/pkg/mod2.py", "# mod2\n");

    // Before staging anything, the whole .venv/ is scratch.
    const before = await scratchOf(dir, PROJECT);
    expect(before.some((entry) => entry.path === ".venv/" || entry.path.startsWith(".venv/"))).toBe(true);

    // Stage one file — this used to dissolve the exemption.
    await exec("git", ["-C", dir, "add", ".venv/lib/python3.12/site-packages/pkg/mod0.py"]);

    // After staging one path, the rest of .venv/ must still be scratch.
    const after = await scratchOf(dir, PROJECT);
    const venvScratch = after.filter((entry) => entry.path.startsWith(".venv"));
    expect(venvScratch.length).toBeGreaterThan(0);
});

// A hidden directory the project already versions (`.docker/` here, on no keep-list) is the project's: a new file in it
// is listed one by one like any loose file, and is work. Taking its ancestor for scratch would also exclude the tracked
// edit beside it from a stage-everything, since an exclude pathspec drops the whole directory from `add -A`.
test("a new file in a hidden directory the project already tracks is work, and its tracked edits stage too", async () => {
    const dir = await tempRepo();
    await put(dir, ".docker/compose.yml", "services: {}\n");
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "docker");
    await put(dir, ".docker/compose.yml", "services: { web: {} }\n");
    await put(dir, ".docker/Dockerfile", "FROM node\n");
    // A wholly new directory inside it lists collapsed, and is judged inside: still the project's.
    await put(dir, ".docker/overrides/dev.yml", "services: {}\n");

    const scratch = await scratchOf(dir, PROJECT);
    expect(scratch).toEqual([]);
    await withScratchExcluded(scratch, (pathspecArgs) => sh(dir, "add", "-A", ...pathspecArgs));
    expect(await sh(dir, "status", "--porcelain")).toBe(["A  .docker/Dockerfile", "M  .docker/compose.yml", "A  .docker/overrides/dev.yml"].join("\n"));
});
