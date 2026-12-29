import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { sleep } from "@intentic/base/async";
import type { RunnerSync } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { Hono } from "hono";
import type { Services } from "../../composition.js";
import type { AgentWorktrees } from "../../conversations/worktrees/worktrees.js";
import { createRunnerGitRefsRoute, createRunnerGitRpcRoute } from "../runner-git.routes.js";
import type { RunnerIdentity } from "../runner-identity.js";

// A parent's repositories behind its own git door, on a socket, and a runner's empty folders to mirror them into. Real git
// on both sides; what the door is asked is kept, since what a sync does not ask is the point of most of these.

const execFileAsync = promisify(execFile);

/** Git as a person at a terminal runs it. Never fetches a missing object by itself: a test asks whether it is here. */
export const git = async (cwd: string, ...args: string[]): Promise<string> =>
    (
        await execFileAsync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], {
            cwd,
            env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
        })
    ).stdout.trim();

const TOKEN = "irt_test-token";
const MAIN = "main";

export interface ParentDoor {
    readonly identity: RunnerIdentity;
    readonly work: string;
    readonly historyRoot: string;
    /** Which repo each connection a git opened to the door was for, in order: one a fetch, one an `ls-remote`. */
    readonly asked: string[];
    /** Holds every answer back this long. */
    lateMs: number;
    readonly commit: (repo: string, files: Readonly<Record<string, string | Buffer>>) => Promise<string>;
    readonly branch: (repo: string, name: string, at?: string) => Promise<string>;
    /** The repos as a pull or a word about the main lines names them. */
    readonly lines: (...repos: string[]) => Promise<{ repo: string; dir: string; mainBranch: string; mainTip: string }[]>;
    readonly pull: (conversationId: string, ...repos: string[]) => Promise<RunnerSync>;
    readonly close: () => void;
}

export const parentDoor = async (): Promise<ParentDoor> => {
    const work = mkdtempSync(join(tmpdir(), "door-parent-work-"));
    const historyRoot = mkdtempSync(join(tmpdir(), "door-parent-hist-"));
    await mkdir(join(historyRoot, "gits"));
    const made = new Set<string>();
    const dirOf = (repo: string): string => (repo === "root" ? work : join(work, repo));
    const services = {
        config: { historyRoot },
        workspace: { root: work },
        logger: { warn: () => undefined, info: () => undefined },
        runners: { verify: async (presented: string) => (presented === TOKEN ? { kind: "enrolled", id: "test-runner" } : { kind: "unknown" }) },
    } as unknown as Services;
    const asked: string[] = [];
    const app = new Hono();
    app.use("/system/runners/git/:repo/*", async (_context, next) => {
        await sleep(door.lateMs);
        await next();
    });
    app.get("/system/runners/git/:repo/info/refs", async (context) => {
        asked.push(decodeURIComponent(context.req.param("repo")));
        return await createRunnerGitRefsRoute(services)(context);
    });
    app.post("/system/runners/git/:repo/git-upload-pack", createRunnerGitRpcRoute(services, "git-upload-pack"));
    app.post("/system/runners/git/:repo/git-receive-pack", createRunnerGitRpcRoute(services, "git-receive-pack"));
    const server = serve({ fetch: app.fetch, port: 0 });
    const lines: ParentDoor["lines"] = (...repos) =>
        Promise.all(repos.map(async (repo) => ({ repo, dir: repo === "root" ? "" : repo, mainBranch: MAIN, mainTip: await git(dirOf(repo), "rev-parse", MAIN) })));
    const door: ParentDoor = {
        identity: { parentUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, id: "test-runner", token: TOKEN, enrolledAt: 0 },
        work,
        historyRoot,
        asked,
        lateMs: 0,
        commit: async (repo, files) => {
            const dir = dirOf(repo);
            if (!made.has(repo)) {
                made.add(repo);
                await mkdir(dir, { recursive: true });
                await git(dir, "init", "-q", "-b", MAIN, "--separate-git-dir", join(historyRoot, "gits", encodeURIComponent(repo)));
            }
            for (const [path, content] of Object.entries(files)) {
                await mkdir(join(dir, path, ".."), { recursive: true });
                await writeFile(join(dir, path), content);
                await git(dir, "add", path);
            }
            await git(dir, "commit", "-q", "-m", Object.keys(files).join(", "));
            return await git(dir, "rev-parse", "HEAD");
        },
        branch: async (repo, name, at = MAIN) => {
            await git(dirOf(repo), "branch", "-f", name, at);
            return await git(dirOf(repo), "rev-parse", name);
        },
        lines,
        pull: async (conversationId, ...repos) => {
            const branch = `agent/${conversationId}`;
            const tipOf = (repo: string): Promise<string | undefined> => git(dirOf(repo), "rev-parse", branch).catch(() => undefined);
            return {
                op: "pull",
                conversationId,
                branch,
                repos: await Promise.all((await lines(...repos)).map(async (line) => ({ ...line, branchTip: await tipOf(line.repo) }))),
                workspaceRepos: repos,
            };
        },
        close: () => void server.close(),
    };
    return door;
};

/** A runner's folders, with no checkout of any conversation's in them. */
export const emptyRunner = (): { readonly workspaceRoot: string; readonly historyRoot: string; readonly worktrees: AgentWorktrees } => ({
    workspaceRoot: mkdtempSync(join(tmpdir(), "door-runner-work-")),
    historyRoot: mkdtempSync(join(tmpdir(), "door-runner-hist-")),
    worktrees: { attached: async () => false, worktreeDir: () => "", withRepoLock: (_repo: string, task: () => Promise<unknown>) => task() } as unknown as AgentWorktrees,
});

export const gitDirOf = (runner: { readonly historyRoot: string }, repo: string): string => join(runner.historyRoot, "gits", encodeURIComponent(repo));
