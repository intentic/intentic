import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitClone, gitCommitAll, gitInit, gitListFiles, gitStageAll, gitStatus, gitSync } from "./commands.js";
import { defaultGit, type GitRunner } from "./runner.js";

const ME = { name: "t", email: "t@t" };
let root: string;
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "intentic-git-test-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

test("a repo inited with its git dir elsewhere takes commits, past an embedded repo git cannot stage", async () => {
    const dir = join(root, "work", "app");
    await gitInit(dir, join(root, "gits", "app"));
    expect((await stat(join(dir, ".git"))).isFile()).toBe(true);
    await writeFile(join(dir, "café.txt"), "a");
    await gitInit(join(dir, "nested"));
    expect(await gitCommitAll(dir, "one", ME)).toBe(true);
    expect(await gitListFiles(dir)).toEqual(["café.txt"]);
    expect(await gitCommitAll(dir, "nothing staged", ME)).toBe(false);
    await writeFile(join(dir, "café.txt"), "b");
    await writeFile(join(dir, "b.txt"), "b");
    // Each entry keeps its leading blank: the first column is the index's state.
    expect(await gitStatus(dir)).toMatchObject({ branch: "main", dirty: true, files: [expect.stringMatching(/^ M /), "?? b.txt", "?? nested/"] });
    await expect(gitStageAll(root)).rejects.toThrow(/not a git repository/);
});

test("gitSync fast-forwards a clean tree strictly behind, and leaves any other as it is", async () => {
    const [upstream, dir] = [join(root, "upstream"), join(root, "app")];
    const commit = async (at: string, file: string): Promise<void> => {
        await writeFile(join(at, file), file);
        await gitCommitAll(at, file, ME);
    };
    await gitInit(upstream);
    await commit(upstream, "one");
    await gitClone(root, "app", upstream, { branch: "main", separateGitDir: join(root, "gits", "app") });
    expect(await gitSync(dir)).toEqual({ status: "current" });

    await commit(upstream, "two");
    await writeFile(join(dir, "one"), "mine");
    expect(await gitSync(dir)).toEqual({ status: "dirty", behind: 1 });
    await writeFile(join(dir, "one"), "one");
    const head = (await defaultGit(upstream, ["rev-parse", "--short", "HEAD"])).stdout.trim();
    expect(await gitSync(dir)).toEqual({ status: "updated", behind: 1, head });

    await commit(upstream, "three");
    await commit(dir, "local");
    expect(await gitSync(dir)).toEqual({ status: "diverged", ahead: 1, behind: 1 });

    await defaultGit(dir, ["checkout", "-q", "--detach"]);
    expect(await gitSync(dir)).toEqual({ status: "no-remote" });
    expect(await gitSync(upstream)).toEqual({ status: "no-remote" });
});

// Argv is world-readable in /proc and is quoted whole in a failure's message, so the header must ride the environment.
test("gitClone hands the auth header to git through its environment, never its arguments", async () => {
    const seen: unknown[] = [];
    const git: GitRunner = async (_dir, args, env) => {
        seen.push(args, env);
        return { stdout: "", stderr: "" };
    };
    await gitClone(root, "extra", "https://example.com/extra.git", { authHeader: "Authorization: Basic abc" }, git);
    expect(seen).toEqual([
        ["clone", "https://example.com/extra.git", "extra"],
        { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraheader", GIT_CONFIG_VALUE_0: "Authorization: Basic abc" },
    ]);
});
