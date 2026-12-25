import { lstat, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, type GitRunner, gitInit } from "@intentic/base/git";
import { repoGitDir, rootExcludes } from "../../workspace/layout/git-layout.js";
import { discoverRepos } from "../../workspace/layout/repo-discovery.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { commit, sh, silentLogger, tempDir, write } from "../git.testing.js";
import { ensureProjectRepo, isProjectFolderRepo, PROJECT_FOLDER_CONFIG } from "./project-repo.js";
import { ensureRepoGitDirs } from "./repo-git-dirs.js";
import { commitRootBaseline, ensureRootRepo } from "./root-repo.js";

// Against real git in the container layout: git dirs on a history root beside the workspace.

const NAME = "my-app";
const FIRST = `Your ${NAME} folder, as this sandbox received it`;

// `files` are what file sync has delivered; without any, the folder is not there yet.
const layout = async (files?: Record<string, string>) => {
    const base = await tempDir();
    const [root, historyRoot] = [join(base, "work"), join(base, "history")];
    const project = join(root, NAME);
    await mkdir(files === undefined ? root : project, { recursive: true });
    await write(project, files ?? {});
    const gitDir = repoGitDir(historyRoot, NAME);
    return { root, historyRoot, project, gitDir, ensure: () => ensureProjectRepo(workspacePaths(root), historyRoot, NAME) };
};

// The commit is the point: an unborn HEAD has nothing to branch from, so a conversation's composition leaves such a repo
// out and nothing an agent writes in the folder can be reviewed or landed.
test.each([
    ["one file sync has not delivered yet", undefined, ""],
    ["one that holds the owner's files", { "README.md": "# my app\n", "src/main.ts": "export {};\n" }, "README.md\nsrc/main.ts"],
])("a folder becomes a repo with its git dir on the history root and all it holds in one commit: %s", async (_what, files, tracked) => {
    const { root, project, gitDir, ensure } = await layout(files);
    expect(await ensure()).toBe("created");
    expect(await sh(project, "rev-parse", "--absolute-git-dir")).toBe(gitDir);
    expect(await sh(project, "log", "--format=%s|%D")).toBe(`${FIRST}|HEAD -> main`);
    expect([await sh(project, "ls-files"), await sh(project, "status", "--porcelain")]).toEqual([tracked, ""]);
    expect(await discoverRepos(root)).toEqual([NAME]);
    // The steady state every later boot repeats.
    expect(await ensure()).toBe("already a repo");
    expect(await sh(project, "rev-list", "--all", "--count")).toBe("1");
});

// An agent's `rm .git` loses the pointer, never the git dir on the history root; a fresh init would orphan what it holds.
test("a git dir whose pointer went missing gets its pointer back, its history whole", async () => {
    const { project, ensure } = await layout({});
    await ensure();
    const committed = await commit(project, { "notes.md": "kept\n" }, "a later snapshot");
    await rm(join(project, ".git"));
    expect(await ensure()).toBe("pointer restored");
    expect(await sh(project, "rev-parse", "HEAD")).toBe(committed);
});

test("a repo an older boot left unborn is given its first commit on the next boot", async () => {
    const { project, gitDir, ensure } = await layout({ "report.md": "written while the repo had no HEAD\n" });
    await gitInit(project, gitDir);
    expect(await ensure()).toBe("first commit taken");
    expect(await sh(project, "ls-files")).toBe("report.md");
});

test("an in-tree git dir is left for the relocation step, which then gives the folder the same layout", async () => {
    const { root, historyRoot, project, gitDir, ensure } = await layout({});
    await sh(project, "init", "-q", "-b", "main");
    expect(await ensure()).toBe("left to relocation");
    expect((await lstat(join(project, ".git"))).isDirectory()).toBe(true);
    await ensureRepoGitDirs(workspacePaths(root), historyRoot, silentLogger);
    expect(await sh(project, "rev-parse", "--absolute-git-dir")).toBe(gitDir);
});

// The boot's order: the root repo first, whose excludes cannot yet name a folder that is not a repo, then this, then the
// baseline.
test("the workspace repo's baseline leaves the project's files out, though they arrived before the folder was a repo", async () => {
    const { root, historyRoot, ensure } = await layout({ "README.md": "# my app\n" });
    await write(root, { "notes.md": "the workspace's own\n" });
    await ensureRootRepo(workspacePaths(root), historyRoot);
    await ensure();
    await commitRootBaseline(workspacePaths(root));
    expect(await readFile(join(repoGitDir(historyRoot, "root"), "info", "exclude"), "utf8")).toBe(`${rootExcludes([NAME]).join("\n")}\n`);
    expect([await sh(root, "ls-files"), await sh(root, "status", "--porcelain")]).toEqual(["notes.md", ""]);
});

test("whether a repo is a project folder is read once per config, and a mark written or taken away since is seen", async () => {
    const dir = await tempDir();
    let reads = 0;
    const counting: GitRunner = (at, args, env) => {
        reads += 1;
        return defaultGit(at, args, env);
    };
    await expect(isProjectFolderRepo(dir, counting)).rejects.toThrow();
    await gitInit(dir);
    expect(await isProjectFolderRepo(dir, counting)).toBe(false);
    reads = 0;
    expect([await isProjectFolderRepo(dir, counting), reads]).toEqual([false, 0]);
    await sh(dir, "config", PROJECT_FOLDER_CONFIG, "true");
    expect(await isProjectFolderRepo(dir, counting)).toBe(true);
    await sh(dir, "config", "--unset", PROJECT_FOLDER_CONFIG);
    expect(await isProjectFolderRepo(dir, counting)).toBe(false);
});
