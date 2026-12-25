import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { observeGitCommands } from "@intentic/base/git";
import { useCheckoutFeed } from "../../../git/feed/checkout-feed.js";
import { ensureRootRepo } from "../../../git/remote/root-repo.js";
import { createLogger } from "../../../logger.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { noIsolation } from "../../worktrees/isolation.testing.js";
import { type AgentWorktrees, type ConversationWorktree, createAgentWorktrees } from "../../worktrees/worktrees.js";

// What the suites that land over real git stand on: a throwaway workspace whose root repo holds a baseline commit, and
// conversations cut from it sharing its object store, as the daemon's do. What a land rests on (a sha, a tree, an index)
// is git's to say, so no stub stands in for it.

const exec = promisify(execFile);
// Every commit the suites make themselves is one stranger's; only its content is ever read.
const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.editor=true"];
export const sh = async (cwd: string, ...args: readonly string[]): Promise<string> => (await exec("git", ["-C", cwd, ...IDENTITY, ...args])).stdout.trim();
export const headOf = (cwd: string): Promise<string> => sh(cwd, "rev-parse", "HEAD");
// Everything in the tree as one commit, answered by its sha.
export const commitAll = async (cwd: string, message = "work"): Promise<string> => {
    await sh(cwd, "add", "-A");
    await sh(cwd, "commit", "-q", "-m", message);
    return headOf(cwd);
};

export type Files = Readonly<Record<string, string | Uint8Array>>;
export const write = async (root: string, files: Files): Promise<void> => {
    for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), content);
    }
};
export const commitFiles = async (cwd: string, files: Files, message?: string): Promise<string> => {
    await write(cwd, files);
    return commitAll(cwd, message);
};
export const read = (root: string, path: string): Promise<string> => readFile(join(root, path), "utf8");

// Twelve lines, so edits far apart stay separate hunks and edits a few lines apart share context.
export const lines = (edits: Readonly<Record<number, string>> = {}): string =>
    `${Array.from({ length: 12 }, (_, index) => edits[index + 1] ?? `line ${index + 1}`).join("\n")}\n`;

export const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
export const perf = createPerfTracker(logger);

const tempDirs: string[] = [];
export const tempDir = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-land-"));
    tempDirs.push(dir);
    return dir;
};
afterEach(async () => {
    useCheckoutFeed(undefined);
    observeGitCommands(() => undefined);
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

export interface LandWorkspace {
    readonly base: string;
    readonly work: string;
    readonly historyRoot: string;
    readonly worktrees: AgentWorktrees;
}

export const worktreesOver = (work: string, historyRoot: string): AgentWorktrees =>
    createAgentWorktrees({ workspace: workspacePaths(work), worktreesRoot: join(historyRoot, "worktrees"), historyRoot, isolation: noIsolation(work, historyRoot), logger, perf });

export const landWorkspace = async (files: Files = { "app.ts": lines() }): Promise<LandWorkspace> => {
    const base = await tempDir();
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    await mkdir(work, { recursive: true });
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await commitFiles(work, files, "baseline");
    return { base, work, historyRoot, worktrees: worktreesOver(work, historyRoot) };
};

// The same with one conversation cut from it: its checkout, and its record as it stands before any land.
export const landConversation = async (files?: Files): Promise<LandWorkspace & { conversation: ConversationWorktree; cwd: string; entry: IsolatedAgent }> => {
    const workspace = await landWorkspace(files);
    const conversation = await workspace.worktrees.ensure("c1", []);
    return { ...workspace, conversation, cwd: conversation.cwd, entry: isolatedAgent(conversation.repos) };
};
