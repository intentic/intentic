import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { HEAVY_CLASSES_FILE, RUN_TARGETS_FILE } from "@intentic/sandbox-contract/schemas/run-targets";
import { STATE_DIR } from "@intentic/constants";
import { convergedExclude, projectExcludes, repoGitDir, rootExcludes, rootPathIsExcluded, syncProjectExclude, syncRootExcludes } from "./git-layout.js";

const NOTE = "# intentic: heavy dependency dirs excluded by default to keep the Changes panel fast.";

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

// Creates a workspace root with a project repo that has an in-place `.git` directory.
const tempWorkspace = async (): Promise<{ root: string; repo: string }> => {
    const root = await mkdtemp(join(tmpdir(), "intentic-layout-"));
    tempDirs.push(root);
    const repo = join(root, "app");
    await mkdir(repo, { recursive: true });
    await sh(repo, "init", "-q", "--initial-branch=main");
    await writeFile(join(repo, "index.ts"), "export {};\n");
    await sh(repo, "add", "-A");
    await sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
    return { root, repo };
};

test("the root repo tracks a root project's run targets and heavy commands and ignores local sandbox state", async () => {
    const root = await mkdtemp(join(tmpdir(), "intentic-root-"));
    tempDirs.push(root);
    await sh(root, "init", "-q", "--initial-branch=main");
    await writeFile(join(root, ".git", "info", "exclude"), `${rootExcludes([]).join("\n")}\n`);
    await mkdir(join(root, STATE_DIR, "local"), { recursive: true });
    await writeFile(join(root, RUN_TARGETS_FILE), `{"targets":[{"name":"play","command":"cargo run"}]}\n`);
    await writeFile(join(root, HEAVY_CLASSES_FILE), `{"classes":[{"id":"capture","scripts":["scripts/capture.py"]}]}\n`);
    await writeFile(join(root, STATE_DIR, "local", "cache.json"), "{}\n");
    expect(await sh(root, "status", "--porcelain", "--untracked-files=all")).toBe(`?? ${HEAVY_CLASSES_FILE}\n?? ${RUN_TARGETS_FILE}`);
});

// A conversation shared as a page brings the page viewer's built files with it (share/share-publish.ts): hundreds of
// them, which once flooded the Changes panel. The daemon owns that folder; what the owner puts in public/ stays theirs.
test("the root repo leaves out the pages Share publishes, and nothing else of public/", async () => {
    const root = await mkdtemp(join(tmpdir(), "intentic-root-"));
    tempDirs.push(root);
    await sh(root, "init", "-q", "--initial-branch=main");
    await writeFile(join(root, ".git", "info", "exclude"), `${rootExcludes([]).join("\n")}\n`);
    await mkdir(join(root, "public", "conversations", "_viewer", "assets"), { recursive: true });
    await writeFile(join(root, "public", "conversations", "_viewer", "assets", "katex.js"), "x\n");
    await writeFile(join(root, "public", "notes.html"), "<p>hi</p>\n");
    expect(await sh(root, "status", "--porcelain", "--untracked-files=all")).toBe("?? public/notes.html");
    expect(rootPathIsExcluded("public/conversations/abc/index.html", [])).toBe(true);
    expect(rootPathIsExcluded("public/notes.html", [])).toBe(false);
});

test("projectExcludes returns an any-depth directory pattern for the IGNORED_DIRS entries no project versions", () => {
    const excludes = projectExcludes();
    expect(excludes.length).toBeGreaterThan(0);
    // Every entry matches the directory at any depth, like `node_modules/`.
    for (const pattern of excludes) {
        expect(pattern).toMatch(/^[^/]+\/$/);
    }
    // .git must not appear (git already ignores its own data directory).
    expect(excludes).not.toContain(".git/");
    // The heavy hitters must be present.
    expect(excludes).toContain("node_modules/");
    expect(excludes).toContain(".venv/");
    expect(excludes).toContain("venv/");
});

test("syncProjectExclude writes heavy-dir patterns into a project repo's info/exclude", async () => {
    const { root, repo } = await tempWorkspace();
    await syncProjectExclude(join(root, "app"));

    const exclude = await readFile(join(repo, ".git", "info", "exclude"), "utf8");
    expect(exclude).toContain("node_modules/");
    expect(exclude).toContain(".venv/");
    // A second call is idempotent — no duplicates.
    await syncProjectExclude(join(root, "app"));
    const after = await readFile(join(repo, ".git", "info", "exclude"), "utf8");
    const count = (after.match(/^node_modules\/$/gm) ?? []).length;
    expect(count).toBe(1);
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
    tempDirs.push(history);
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

test("a node_modules dir in a project repo is hidden from git status after syncProjectExclude", async () => {
    const { root, repo } = await tempWorkspace();
    // Create a fake node_modules with files.
    await mkdir(join(repo, "node_modules", "pkg"), { recursive: true });
    await writeFile(join(repo, "node_modules", "pkg", "index.js"), "module.exports = {};\n");

    // Before the exclude, node_modules shows up as untracked.
    const before = await sh(repo, "status", "--porcelain", "-uall");
    expect(before).toContain("node_modules/");

    // Apply the excludes.
    await syncProjectExclude(join(root, "app"));

    // After the exclude, node_modules is hidden.
    const after = await sh(repo, "status", "--porcelain", "-uall");
    expect(after).not.toContain("node_modules/");
});

test("a dependency dir nested anywhere in a project repo is hidden too, where the user's 53k files were", async () => {
    const { root, repo } = await tempWorkspace();
    await mkdir(join(repo, ".local", "lib", "node_modules", "pkg"), { recursive: true });
    await writeFile(join(repo, ".local", "lib", "node_modules", "pkg", "index.js"), "module.exports = {};\n");
    await mkdir(join(repo, "backend", ".venv", "lib"), { recursive: true });
    await writeFile(join(repo, "backend", ".venv", "lib", "site.py"), "\n");
    await writeFile(join(repo, "backend", "main.py"), "print('hi')\n");
    await syncProjectExclude(join(root, "app"));
    expect(await sh(repo, "status", "--porcelain", "-uall")).toBe("?? backend/main.py");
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

// The owner's repo decides what it versions: only dirs nobody commits are excluded on its behalf. A Yarn Berry project
// commits `.yarn/releases` (scratch.ts keeps `.yarn` as work for the same reason), and a JavaScript action commits its
// built `dist/`, so a new file in either must still reach `git status` and a stage-all.
test("syncProjectExclude leaves dirs a project may version visible: .yarn/ and dist/", async () => {
    const { root, repo } = await tempWorkspace();
    await mkdir(join(repo, ".yarn", "releases"), { recursive: true });
    await writeFile(join(repo, ".yarn", "releases", "yarn-4.5.0.cjs"), "// yarn\n");
    await mkdir(join(repo, "dist"), { recursive: true });
    await writeFile(join(repo, "dist", "index.js"), "// built action\n");
    await syncProjectExclude(join(root, "app"));
    expect((await sh(repo, "status", "--porcelain", "-uall")).split("\n")).toEqual(["?? .yarn/releases/yarn-4.5.0.cjs", "?? dist/index.js"]);
});

// A build that excluded more than this one does left its patterns under the note; the sync takes back exactly those and
// keeps every row the owner wrote, above the block or below it.
test("convergedExclude drops patterns an earlier build wrote, keeps the owner's rows, and settles", () => {
    const earlier = ["# git ls-files --others --exclude-from=.git/info/exclude", "*.secret", NOTE, "node_modules/", "dist/", ".yarn/", ".venv/", "build/", ""].join("\n");
    const lines = ["node_modules/", ".venv/"];
    const converged = convergedExclude(earlier, lines);
    expect(converged).toBe(["# git ls-files --others --exclude-from=.git/info/exclude", "*.secret", NOTE, "node_modules/", ".venv/", "build/", ""].join("\n"));
    expect(convergedExclude(converged, lines)).toBe(converged);
    // An owner who excludes a pattern already holds it: the block leaves it to them.
    expect(convergedExclude("node_modules/\n", lines)).toBe(`node_modules/\n${NOTE}\n.venv/\n`);
    expect(convergedExclude("", [])).toBe("");
});
