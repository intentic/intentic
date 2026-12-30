import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import { type Logger, pino } from "pino";
import type { AgentWorktrees } from "../conversations/worktrees/worktrees.js";
import type { Services } from "../composition.js";
import { claudeStoreOf } from "../sessions/session-store.js";
import { opt } from "../opt.js";
import { workspacePaths } from "../workspace/workspace.js";
import { ownCheckoutNote, sharedTreeNote } from "../agent/prompt/turn-preamble.js";

// Route harness's recording fakes: the two process supervisors, inert history/files seams a test overrides selectively,
// and a temp workspace for repo-discovery suites. `services` composes the inert ones.

// What a conversation's opening turn discloses before its runtime says anything: where its files live (turn-preamble.ts).
// The root is the workspace these services run on, whose repositories declare no end-of-turn check, so no note about
// checks follows (agent/prompt/checks-note.ts). A main-tree turn works in the shared checkout itself.
export const MAIN_TREE_OPENING_PREAMBLE: AgentEvent = { kind: "preamble", notes: [sharedTreeNote(WORKSPACE_ROOT)] };
// An isolated turn in a namespaced runtime sees its own worktree at the root.
export const OWN_CHECKOUT_OPENING_PREAMBLE: AgentEvent = { kind: "preamble", notes: [ownCheckoutNote(WORKSPACE_ROOT, false)] };

// A temp workspace on disk for repo discovery: each entry is a repo dir with a `.git`, optionally an operator/ panel
// (package.json with a dev script).
export const tempWorkspace = (repos: { name: string; panel?: boolean }[]): ReturnType<typeof workspacePaths> => {
    const root = mkdtempSync(join(tmpdir(), "panels-"));
    for (const repo of repos) {
        const dir = join(root, repo.name);
        mkdirSync(join(dir, ".git"), { recursive: true });
        if (repo.panel === true) {
            mkdirSync(join(dir, "operator"), { recursive: true });
            writeFileSync(join(dir, "operator", "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
        }
    }
    return workspacePaths(root);
};

// Inert history, no snapshots recorded, every id unknown; a test overrides just the members it asserts on.
export const fakeHistory = (overrides: Partial<Services["history"]> = {}): Services["history"] =>
    unstubbed("history", {
        start: () => {},
        stop: () => {},
        snapshot: async () => undefined,
        checkpointIn: async () => {},
        notifyUserWrite: () => {},
        list: async () => [],
        diff: async () => undefined,
        fileDiff: async () => undefined,
        restore: async () => false,
        ...overrides,
    });

// A real logger whose lines are kept, parsed and stripped of pid and time, for a suite asserting what a path logged at
// which level; every level is kept, so a suite filters by `message`.
export const recordingLogger = (): { readonly lines: Record<string, unknown>[]; readonly logger: Logger } => {
    const lines: Record<string, unknown>[] = [];
    const logger = pino(
        { level: "trace", timestamp: false, messageKey: "message", formatters: { level: (label) => ({ level: label }) } },
        {
            write: (line: string) => {
                const { pid: _pid, hostname: _hostname, ...kept } = JSON.parse(line) as Record<string, unknown>;
                lines.push(kept);
            },
        },
    );
    return { lines, logger };
};

const exec = promisify(execFile);

// What a git command printed, trimmed; the runner every real-checkout suite reads its trees back with.
export const gitOut = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();

// A main tree holding one committed file and a conversation's worktree on its own branch: real git for exactly what a
// land touches, every other worktree member inert. `root` holds both, for the suite to remove.
export const realCheckout = async (
    id: string,
): Promise<{ readonly root: string; readonly work: string; readonly worktree: string; readonly worktrees: AgentWorktrees }> => {
    const root = await mkdtemp(join(tmpdir(), "intentic-turn-end-"));
    const work = join(root, "work");
    const worktree = join(root, "worktrees", id);
    await mkdir(work, { recursive: true });
    await gitOut(work, "init", "-q", "-b", "main");
    await writeFile(join(work, "app.ts"), "line one\n");
    await gitOut(work, "add", "-A");
    await gitOut(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "baseline");
    await gitOut(work, "worktree", "add", "-q", "-b", `agent/${id}`, worktree, "HEAD");
    const repos = [{ repo: "root", base: await gitOut(work, "rev-parse", "HEAD") }];
    return {
        root,
        work,
        worktree,
        worktrees: {
            conversationDir: () => worktree,
            worktreeDir: () => worktree,
            mainDir: () => work,
            sessionStore: (entry) => claudeStoreOf(work, root, entry),
            presence: async () => "present",
            // Read off the real checkout, so a test that moves it to a branch of its own sees what the daemon would.
            attached: async () => (await gitOut(worktree, "rev-parse", "--abbrev-ref", "HEAD")) === `agent/${id}`,
            onDisk: async () => new Set<string>(),
            elsewhere: async () => {
                const branch = await gitOut(worktree, "rev-parse", "--abbrev-ref", "HEAD");
                return branch === `agent/${id}` ? [] : [{ repo: "root", ...opt("branch", branch === "HEAD" ? undefined : branch) }];
            },
            snapshot: async () => repos,
            ensure: async () => ({ cwd: worktree, branch: `agent/${id}`, repos, fence: undefined, elsewhere: [] }),
            remove: async () => {},
            retire: async () => {},
            reapRepoCheckout: async () => {},
            prune: async () => {},
            withRepoLock: (_repo, task) => task(),
            repoBusy: () => false,
            // A real linked worktree: nothing to re-link.
            relink: async () => [],
            healShared: async () => [],
            giveBackSpares: async () => 0,
            settleSubmodules: async () => undefined,
            submodulesAt: (checkout, repo, held) => ({ checkout, main: checkout, id: held, repo, workspaceRoot: checkout, historyRoot: checkout, logger: { info: () => undefined, warn: () => undefined } }),
        },
    };
};
