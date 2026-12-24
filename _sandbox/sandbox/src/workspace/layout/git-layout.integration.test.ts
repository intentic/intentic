import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { HEAVY_CLASSES_FILE, RUN_TARGETS_FILE } from "@intentic/sandbox-contract/schemas/run-targets";
import { STATE_DIR } from "@intentic/constants";
import { diskTree } from "../disk-tree.testing.js";
import { repoGitDir, rootExcludes, rootPathIsExcluded, syncProjectExclude, syncRootExcludes } from "./git-layout.js";

const NOTE = "# intentic: heavy dependency dirs excluded by default to keep the Changes panel fast.";

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const untracked = async (cwd: string): Promise<string[]> =>
    (await sh(cwd, "status", "--porcelain", "--untracked-files=all")).split("\n").map((row) => row.replace(/^\?\? /, "")).toSorted();
// Creates a workspace root with a project repo that has an in-place `.git` directory.
const tempWorkspace = async (): Promise<{ root: string; repo: string }> => {
    const root = await mkdtemp(join(tmpdir(), "intentic-layout-"));
    const repo = join(root, "app");
    await mkdir(repo, { recursive: true });
    await sh(repo, "init", "-q", "--initial-branch=main");
    await writeFile(join(repo, "index.ts"), "export {};\n");
    await sh(repo, "add", "-A");
    await sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
    return { root, repo };
};

// A conversation shared as a page before 1.470.0 stands beside the page viewer's built files: hundreds of them, which once
// flooded the Changes panel. The daemon owns that folder; what the owner puts in public/ stays theirs.
test("the root repo tracks a root project's run files and its public/, and leaves out local state and the pages Share published", async () => {
    const root = await diskTree({
        [RUN_TARGETS_FILE]: "{}",
        [HEAVY_CLASSES_FILE]: "{}",
        [`${STATE_DIR}/local/cache.json`]: "{}",
        "public/conversations/_viewer/assets/katex.js": "x",
        "public/notes.html": "<p>hi</p>",
    });
    await sh(root, "init", "-q", "--initial-branch=main");
    await writeFile(join(root, ".git", "info", "exclude"), `${rootExcludes([]).join("\n")}\n`);
    expect(await untracked(root)).toEqual([HEAVY_CLASSES_FILE, RUN_TARGETS_FILE, "public/notes.html"]);
    expect(["public/conversations/abc/index.html", "public/notes.html"].map((path) => rootPathIsExcluded(path, []))).toEqual([true, false]);
});

// The owner's repo decides what it versions: only dirs nobody commits are excluded on its behalf, at any depth (one
// user's 53k files were nested). A Yarn Berry project commits `.yarn/releases` and a JavaScript action its built `dist/`,
// so a new file in either must still reach `git status` and a stage-all.
test("a project repo's dependency folders are hidden wherever they sit, and folders a project may version are not", async () => {
    const { repo } = await tempWorkspace();
    await diskTree(
        {
            "node_modules/pkg/index.js": "x",
            ".local/lib/node_modules/pkg/index.js": "x",
            "backend/.venv/lib/site.py": "x",
            "backend/main.py": "x",
            ".yarn/releases/yarn-4.5.0.cjs": "x",
            "dist/index.js": "x",
        },
        repo,
    );
    await syncProjectExclude(repo);
    expect(await untracked(repo)).toEqual([".yarn/releases/yarn-4.5.0.cjs", "backend/main.py", "dist/index.js"]);
});

test("an exclude found right is looked at again once it, or the repository behind the path, is another", async () => {
    const { root, repo } = await tempWorkspace();
    const exclude = join(repo, ".git", "info", "exclude");
    await syncProjectExclude(repo);
    // The first pass that writes nothing is the one that remembers it.
    await syncProjectExclude(repo);
    await writeFile(exclude, "mine/\n");
    await syncProjectExclude(repo);
    expect(await readFile(exclude, "utf8")).toContain("node_modules/");
    expect(await readFile(exclude, "utf8")).toContain("mine/");
    await syncProjectExclude(repo);
    await rm(repo, { recursive: true, force: true });
    await mkdir(repo);
    await sh(repo, "init", "-q", "--initial-branch=main");
    await syncProjectExclude(repo);
    expect(await readFile(exclude, "utf8")).toContain("node_modules/");
    expect(await sh(root, "-C", "app", "status", "--porcelain")).toBe("");
});

test("the root's list follows the repo set, and a block written into it since, onto the history scope", async () => {
    const history = await mkdtemp(join(tmpdir(), "intentic-history-"));
    const own = join(repoGitDir(history, "root"), "info", "exclude");
    const scope = join(history, "scopes", "root.git", "info", "exclude");
    await mkdir(join(own, ".."), { recursive: true });
    await mkdir(join(scope, ".."), { recursive: true });
    await syncRootExcludes(history, ["app"]);
    await syncRootExcludes(history, ["app"]);
    expect(await readFile(scope, "utf8")).toContain("/app/");
    const hidden = "# intentic: kept hidden after a land changed the ignore rules that hid them\n/big.bin\n# intentic: end kept hidden\n";
    await writeFile(own, `${await readFile(own, "utf8")}${hidden}`);
    await syncRootExcludes(history, ["app"]);
    expect(await readFile(scope, "utf8")).toContain("/big.bin");
    await syncRootExcludes(history, ["app", "tool"]);
    expect(await readFile(scope, "utf8")).toContain("/tool/");
});

test("syncProjectExclude follows a relative .git pointer and a linked worktree to the git dir git reads", async () => {
    const { root, repo } = await tempWorkspace();
    // A checkout whose `.git` file points at a git dir beside it, relatively.
    await exec("git", ["-C", repo, "worktree", "add", "-q", join(root, "linked"), "-b", "side"]);
    await writeFile(join(root, "linked", ".git"), (await readFile(join(root, "linked", ".git"), "utf8")).replace(join(repo, ".git"), "../app/.git"));
    await syncProjectExclude(join(root, "linked"));
    // The linked worktree's own git dir has no say over excludes; the common one does.
    expect(await readFile(join(repo, ".git", "info", "exclude"), "utf8")).toContain("node_modules/");
    await mkdir(join(root, "linked", "node_modules"), { recursive: true });
    await writeFile(join(root, "linked", "node_modules", "x.js"), "\n");
    expect(await sh(join(root, "linked"), "status", "--porcelain", "-uall")).toBe("");
});

// A build that excluded more than this one does left its patterns under the note; the sync takes back exactly those and
// keeps every row the owner wrote, above the block or below it.
test("the sync drops patterns an earlier build wrote, keeps the owner's rows, and settles", async () => {
    const { repo } = await tempWorkspace();
    const exclude = join(repo, ".git", "info", "exclude");
    await writeFile(exclude, ["# the owner's own", "*.secret", NOTE, "node_modules/", "dist/", ".yarn/", ".venv/", "build/", ""].join("\n"));
    await syncProjectExclude(repo);
    const rows = (await readFile(exclude, "utf8")).split("\n");
    expect(rows.slice(0, 3)).toEqual(["# the owner's own", "*.secret", NOTE]);
    expect(rows.slice(-2)).toEqual(["build/", ""]);
    expect(rows.filter((row) => row === "dist/" || row === ".yarn/")).toEqual([]);
    expect(rows.filter((row) => row === "node_modules/")).toHaveLength(1);
    await syncProjectExclude(repo);
    expect((await readFile(exclude, "utf8")).split("\n")).toEqual(rows);
});
