import { execFile } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { serve, type ServerType } from "@hono/node-server";
import { STATE_DIR } from "@intentic/constants";
import type { RunnerSync } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { Hono } from "hono";
import type { Services } from "../composition.js";
import type { AgentWorktrees } from "../conversations/worktrees/worktrees.js";
import { createRunnerGitRefsRoute, createRunnerGitRpcRoute } from "./runner-git.routes.js";
import type { RunnerIdentity } from "./runner-identity.js";
import { syncFromParent } from "./runner-sync.js";

// The mirror's shape against a parent whose own changes shape: a folder that becomes a repository, a repository that
// becomes a folder or goes, and a mirror whose working dir holds what its next main line wants to write. A pull into
// any of them goes on, since the mirror is a copy and the parent's main line is what it is a copy of. Real git on both
// sides, over the parent's own git door.

const execFileAsync = promisify(execFile);
const git = async (cwd: string, args: string[]): Promise<string> =>
    (await execFileAsync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd })).stdout.trim();

const TOKEN = "irt_test-token";
const MAIN = "main";
const capabilities = join(STATE_DIR, "config", "capabilities.json");

let server: ServerType;
// Answers the root repo's git this much later than the others'.
let rootLateMs = 0;
let parentWork: string;
let parentHistory: string;
let identity: RunnerIdentity;
let runner: { workspaceRoot: string; historyRoot: string; worktrees: AgentWorktrees };

const gitDir = (historyRoot: string, repo: string): string => join(historyRoot, "gits", encodeURIComponent(repo));

// A repository in the parent, its git dir where the parent keeps every one.
const parentRepo = async (repo: string): Promise<string> => {
    const dir = repo === "root" ? parentWork : join(parentWork, repo);
    await mkdir(dir, { recursive: true });
    await mkdir(join(parentHistory, "gits"), { recursive: true });
    await git(dir, ["init", "-b", MAIN, "--separate-git-dir", gitDir(parentHistory, repo)]);
    return dir;
};

const write = async (dir: string, files: Record<string, string>): Promise<void> => {
    for (const [path, text] of Object.entries(files)) {
        await mkdir(join(dir, path, ".."), { recursive: true });
        await writeFile(join(dir, path), text);
    }
};

const commit = async (dir: string, message: string): Promise<string> => {
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-m", message]);
    return await git(dir, ["rev-parse", "HEAD"]);
};

// `workspaceRepos` is what the parent says it has, which is what it pulls unless a test says otherwise.
const pull = async (repos: readonly string[], said: string[] = [], workspaceRepos: readonly string[] = repos): Promise<string[]> => {
    const sync: RunnerSync = {
        op: "pull",
        conversationId: "conv1",
        branch: "agent/conv1",
        repos: repos.map((repo) => ({ repo, dir: repo === "root" ? "" : repo, mainBranch: MAIN })),
        workspaceRepos: [...workspaceRepos],
    };
    await syncFromParent(runner, identity, sync, (line) => void said.push(line));
    return said;
};

const here = (path: string): Promise<string> => readFile(join(runner.workspaceRoot, path), "utf8");
const headOf = (repo: string): Promise<string> =>
    git(repo === "root" ? runner.workspaceRoot : join(runner.workspaceRoot, repo), ["rev-parse", "HEAD"]);

beforeEach(async () => {
    parentWork = mkdtempSync(join(tmpdir(), "mirror-parent-work-"));
    parentHistory = mkdtempSync(join(tmpdir(), "mirror-parent-hist-"));
    runner = {
        workspaceRoot: mkdtempSync(join(tmpdir(), "mirror-runner-work-")),
        historyRoot: mkdtempSync(join(tmpdir(), "mirror-runner-hist-")),
        worktrees: {
            attached: async () => false,
            worktreeDir: () => "",
            withRepoLock: (_repo: string, task: () => Promise<unknown>) => task(),
        } as unknown as AgentWorktrees,
    };
    const services = {
        config: { historyRoot: parentHistory },
        logger: { warn: () => undefined, info: () => undefined },
        runners: { verify: async (presented: string) => (presented === TOKEN ? { kind: "enrolled", id: "test-runner" } : { kind: "unknown" }) },
    } as unknown as Services;
    rootLateMs = 0;
    const app = new Hono();
    app.use("/system/runners/git/root/*", async (_context, next) => {
        await sleep(rootLateMs);
        await next();
    });
    app.get("/system/runners/git/:repo/info/refs", createRunnerGitRefsRoute(services));
    app.post("/system/runners/git/:repo/git-upload-pack", createRunnerGitRpcRoute(services, "git-upload-pack"));
    app.post("/system/runners/git/:repo/git-receive-pack", createRunnerGitRpcRoute(services, "git-receive-pack"));
    server = serve({ fetch: app.fetch, port: 0 });
    identity = { parentUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, id: "test-runner", token: TOKEN, enrolledAt: 0 };
});

afterEach(() => {
    server.close();
});

// The parent's `engine/` leaves the root repo for a repository of its own, which root keeps as a submodule's gitlink.
const splitOut = async (root: string): Promise<{ readonly engine: string; readonly rootTip: string; readonly engineTip: string }> => {
    await git(root, ["rm", "-r", "-q", "--cached", "engine"]);
    const engine = await parentRepo("engine");
    await rm(join(engine, "src/in-root.rs"), { force: true });
    await write(engine, { "src/lib.rs": "the engine, on its own\n" });
    const engineTip = await commit(engine, "engine on its own");
    await git(root, ["update-index", "--add", "--cacheinfo", `160000,${engineTip},engine`]);
    await git(root, ["commit", "-m", "engine is a submodule"]);
    return { engine, engineTip, rootTip: await git(root, ["rev-parse", "HEAD"]) };
};

// 2026-12-25, shinobi-society on omen-runner: `integra/` had become a repository of its own since the runner's last
// pull. The root repo was still fetching (4.5 minutes) when `integra` was through, so its mirror was made in the folder
// the root repo's files still filled, and the turn ended on "untracked working tree files would be overwritten by
// checkout", a list of every file in it.
test("a folder the parent made a repository of its own becomes one here, over the files the root repo had there", async () => {
    const root = await parentRepo("root");
    await write(root, { "readme.md": "hello\n", "engine/src/in-root.rs": "gone since\n", "engine/src/lib.rs": "the engine, in root\n" });
    await commit(root, "first");
    await pull(["root"]);
    // What a build left there, which the root repo never tracked.
    await write(runner.workspaceRoot, { "engine/scripts/__pycache__/mocap.pyc": "junk\n" });

    const { rootTip, engineTip } = await splitOut(root);
    rootLateMs = 400;
    await pull(["root", "engine"]);

    expect(await headOf("root")).toBe(rootTip);
    expect(await headOf("engine")).toBe(engineTip);
    expect(await here("engine/src/lib.rs")).toBe("the engine, on its own\n");
    expect(existsSync(join(runner.workspaceRoot, "engine/src/in-root.rs"))).toBe(false);
});

// What the same day left there: a build before the mirror noted what it last checked out, whose daemon had since committed
// its own connections onto the root repo's main and a stray file as the whole history of the repository that failed.
test("a mirror an older build committed into goes on, its own definition kept", async () => {
    const root = await parentRepo("root");
    await write(root, { "engine/src/lib.rs": "the engine, in root\n", [capabilities]: '{"from":"parent-1"}\n' });
    await git(root, ["add", "-A", "-f"]);
    await git(root, ["commit", "-m", "first"]);
    const { rootTip, engineTip } = await splitOut(root);
    await pull(["root"]);
    await git(runner.workspaceRoot, ["update-ref", "-d", "refs/runner-parent/checked-out"]);
    await write(runner.workspaceRoot, { [capabilities]: '{"from":"runner"}\n' });
    await git(runner.workspaceRoot, ["commit", "-am", "Your edits: 2 files"]);
    await write(runner.workspaceRoot, { "engine/scripts/mocap.pyc": "junk\n", "engine/src/lib.rs": "half checked out\n" });
    const engineHere = join(runner.workspaceRoot, "engine");
    await git(engineHere, ["init", "-b", MAIN, "--separate-git-dir", gitDir(runner.historyRoot, "engine")]);
    await commit(engineHere, "Your edits: 1 file");

    await pull(["root", "engine"]);

    expect(await headOf("root")).toBe(rootTip);
    expect(await here(capabilities)).toBe('{"from":"runner"}\n');
    expect(await headOf("engine")).toBe(engineTip);
    expect(await here("engine/src/lib.rs")).toBe("the engine, on its own\n");
    expect(await git(engineHere, ["status", "--porcelain"])).toBe("");
});

// The root repo's submodule entry trails the repository it names whenever that moves first, which is most of the time.
test("a repository ahead of the submodule entry the root repo holds is no edit of the mirror's", async () => {
    const root = await parentRepo("root");
    await write(root, { "engine/src/lib.rs": "in root\n" });
    await commit(root, "first");
    const { engine } = await splitOut(root);
    await write(engine, { "src/lib.rs": "ahead of what root names\n" });
    const ahead = await commit(engine, "ahead");
    await pull(["root", "engine"]);

    await write(root, { "readme.md": "root moved too\n" });
    await git(root, ["add", "readme.md"]);
    await git(root, ["commit", "-m", "root moved"]);
    const said = await pull(["root", "engine"]);

    expect(await headOf("engine")).toBe(ahead);
    expect(await here("readme.md")).toBe("root moved too\n");
    expect(said.filter((line) => line.includes("kept"))).toEqual([]);
});

test("a repository the parent folded back into the root repo is a folder of it here again", async () => {
    const root = await parentRepo("root");
    const engine = await parentRepo("engine");
    await write(engine, { "src/lib.rs": "on its own\n", "src/gone.rs": "only while it was a repository\n" });
    await commit(engine, "engine");
    await write(root, { "readme.md": "hello\n" });
    await git(root, ["add", "readme.md"]);
    await git(root, ["commit", "-m", "first"]);
    await pull(["root", "engine"]);

    await rm(join(engine, ".git"));
    await rm(join(engine, "src/gone.rs"));
    await write(engine, { "src/lib.rs": "in root now\n" });
    const rootTip = await commit(root, "engine folded in");
    await pull(["root"]);

    expect(await headOf("root")).toBe(rootTip);
    expect(await here("engine/src/lib.rs")).toBe("in root now\n");
    expect(existsSync(join(runner.workspaceRoot, "engine/.git"))).toBe(false);
    expect(existsSync(join(runner.workspaceRoot, "engine/src/gone.rs"))).toBe(false);
    expect(await git(runner.workspaceRoot, ["status", "--porcelain"])).toBe("");
});

// Work an agent did in a repository only the runner has would go nowhere: no push names it.
test("a repository the parent does not have leaves the mirror, its commits kept in its git dir", async () => {
    const root = await parentRepo("root");
    await write(root, { "readme.md": "hello\n" });
    await commit(root, "first");
    const site = join(runner.workspaceRoot, "site");
    await mkdir(site, { recursive: true });
    await mkdir(join(runner.historyRoot, "gits"), { recursive: true });
    await git(site, ["init", "-b", MAIN, "--separate-git-dir", gitDir(runner.historyRoot, "site")]);
    await write(site, { "index.html": "starter site\n" });
    const starter = await commit(site, "chore: starter site");

    await pull(["root"]);

    expect(existsSync(site)).toBe(false);
    expect(await git(gitDir(runner.historyRoot, "site"), ["rev-parse", MAIN])).toBe(starter);
});

// A runner whose own daemon committed its connections (a quiet save, "Your edits: 2 files") lost them at the next pull,
// which took the parent's list, naming connections the runner holds no secret for.
test("the runner's own definition stays its own when something committed it here", async () => {
    const root = await parentRepo("root");
    await write(root, { [capabilities]: '{"from":"parent-1"}\n' });
    await git(root, ["add", "-A", "-f"]);
    await git(root, ["commit", "-m", "first"]);
    await pull(["root"]);
    await write(runner.workspaceRoot, { [capabilities]: '{"from":"runner"}\n' });
    await git(runner.workspaceRoot, ["commit", "-am", "Your edits"]);

    await write(root, { [capabilities]: '{"from":"parent-2"}\n' });
    const rootTip = await commit(root, "parent's connections moved");
    await pull(["root"]);

    expect(await headOf("root")).toBe(rootTip);
    expect(await here(capabilities)).toBe('{"from":"runner"}\n');
});

test("a definition file the runner never changed follows the parent's", async () => {
    const root = await parentRepo("root");
    await write(root, { [capabilities]: '{"from":"parent-1"}\n' });
    await git(root, ["add", "-A", "-f"]);
    await git(root, ["commit", "-m", "first"]);
    await pull(["root"]);
    await write(root, { [capabilities]: '{"from":"parent-2"}\n' });
    await commit(root, "parent's connections moved");
    await pull(["root"]);
    expect(await here(capabilities)).toBe('{"from":"parent-2"}\n');
});

// Git finds a repository by looking up from where it stands: in a folder that lost its `.git`, that is the root repo,
// which the nested repository's main line would then have been checked out into.
test("a nested mirror whose folder lost its .git is linked again, never read as the root repo", async () => {
    const root = await parentRepo("root");
    const engine = await parentRepo("engine");
    await write(engine, { "src/lib.rs": "engine\n" });
    const engineTip = await commit(engine, "engine");
    await write(root, { "readme.md": "hello\n" });
    await git(root, ["add", "readme.md"]);
    await git(root, ["commit", "-m", "first"]);
    const rootTip = await git(root, ["rev-parse", "HEAD"]);
    await pull(["root", "engine"]);
    await rm(join(runner.workspaceRoot, "engine"), { recursive: true });

    await pull(["root", "engine"]);

    expect(await headOf("engine")).toBe(engineTip);
    expect(await headOf("root")).toBe(rootTip);
    expect(await here("readme.md")).toBe("hello\n");
});

// A list the parent read while its own workspace was changing must not take a repository out of every runner.
test("a list of repositories that leaves out one the pull itself carries removes nothing", async () => {
    const root = await parentRepo("root");
    const engine = await parentRepo("engine");
    const audio = await parentRepo("audio");
    await write(engine, { "src/lib.rs": "engine\n" });
    await commit(engine, "engine");
    await write(audio, { "mix.rs": "audio\n" });
    await commit(audio, "audio");
    await write(root, { "readme.md": "hello\n" });
    await git(root, ["add", "readme.md"]);
    await git(root, ["commit", "-m", "first"]);
    await pull(["root", "engine", "audio"]);

    await pull(["root", "engine"], [], ["root"]);
    expect(await here("audio/mix.rs")).toBe("audio\n");
    await pull(["root", "engine"], [], ["root", "engine"]);
    expect(existsSync(join(runner.workspaceRoot, "audio"))).toBe(false);
});

// A repository made by hand where a pull is about to put the parent's is moved aside whole, never in the way of a turn.
test("a repository made by hand in the runner's copy is set aside, and the parent's takes its folder", async () => {
    const root = await parentRepo("root");
    const engine = await parentRepo("engine");
    await write(engine, { "src/lib.rs": "engine\n" });
    const engineTip = await commit(engine, "engine");
    await write(root, { "readme.md": "hello\n" });
    await git(root, ["add", "readme.md"]);
    await git(root, ["commit", "-m", "first"]);
    await pull(["root"]);
    const byHand = join(runner.workspaceRoot, "engine");
    await mkdir(byHand);
    await git(byHand, ["init", "-b", MAIN]);
    await write(byHand, { "src/lib.rs": "tried here\n" });
    const tried = await commit(byHand, "tried here");

    const said = await pull(["root", "engine"]);

    expect(await headOf("engine")).toBe(engineTip);
    expect(await here("engine/src/lib.rs")).toBe("engine\n");
    const aside = said.join("\n").match(/is kept in (\S+)/)?.[1] ?? "not said";
    expect(await git(aside, ["rev-parse", MAIN])).toBe(tried);
});

test("a file in the way of the parent's next main line is kept under a rescue ref, and the pull goes on", async () => {
    const root = await parentRepo("root");
    await write(root, { "readme.md": "hello\n" });
    await commit(root, "first");
    await pull(["root"]);
    await write(runner.workspaceRoot, { "notes.md": "written here by hand\n", "same.md": "alike on both\n" });

    await write(root, { "notes.md": "the parent's notes\n", "same.md": "alike on both\n" });
    await commit(root, "notes");
    const said = await pull(["root"]);

    expect(await here("notes.md")).toBe("the parent's notes\n");
    const kept = await git(runner.workspaceRoot, ["for-each-ref", "--format=%(objectname)", "refs/runner-rescue/main-line/"]);
    expect(await git(runner.workspaceRoot, ["show", `${kept}:notes.md`])).toBe("written here by hand");
    expect(said.filter((line) => line.includes(" kept "))).toHaveLength(1);
});
