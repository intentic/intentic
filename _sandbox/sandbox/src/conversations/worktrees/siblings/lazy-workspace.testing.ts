import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { defaultGit, gitInit, type GitRunner } from "@intentic/base/git";
import { ensureRootRepo } from "../../../git/remote/root-repo.js";
import { createLogger } from "../../../logger.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { GIB, type HistorySpace } from "../../../system/resources/storage/checkout-space.js";
import { repoGitDir } from "../../../workspace/layout/git-layout.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import type { TurnIsolation } from "../isolation.js";
import { noIsolation } from "../isolation.testing.js";
import { type AgentWorktrees, createAgentWorktrees } from "../worktrees.js";
import { siblingsShown } from "./sibling-repos.js";

const exec = promisify(execFile);
export const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
export const commitAll = async (dir: string, message: string): Promise<string> => {
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
    return sh(dir, "rev-parse", "HEAD");
};

/** The nested repositories of `lazyWorkspace`, beside its root. */
export const NESTED = ["alpha", "beta", "delta", "epsilon", "gamma"] as const;

export interface LazyWorkspace {
    readonly work: string;
    readonly historyRoot: string;
    readonly worktrees: AgentWorktrees;
    // Every `git worktree` run since the last reading, as `<verb> <repo>`, sorted.
    readonly worktreeOps: () => string[];
}

// A disk with room, whatever the volume under the tests has: CI's machine lane mounts a 2 GB tmpfs at /history, under
// the floor checkout admission keeps free, so its own reading refuses every checkout.
const roomyDisk = async (): Promise<HistorySpace> => ({ freeBytes: 500 * GIB, totalBytes: 1000 * GIB });

/** A container that says it can build namespaces, with the plan a real one makes of a conversation's siblings. */
export const claimedIsolation = (work: string, historyRoot: string): TurnIsolation => {
    const base = noIsolation(work, historyRoot);
    return {
        ...base,
        available: async () => true,
        planFor: async (worktree, fence) => {
            const plan = await base.planFor(worktree, fence);
            const siblings = await siblingsShown(plan);
            return siblings === undefined ? plan : { ...plan, siblings };
        },
    };
};

/**
 * A workspace shaped as production's in `base`: a root repository and five nested ones, each holding `file.txt`, their
 * git directories on the history volume, and the conversations' worktrees over them with every `git worktree` counted.
 */
export const lazyWorkspace = async (base: string, isolationOf: (work: string, historyRoot: string) => TurnIsolation = claimedIsolation): Promise<LazyWorkspace> => {
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = workspacePaths(work);
    await mkdir(work, { recursive: true });
    for (const repo of NESTED) {
        const dir = join(work, repo);
        await gitInit(dir, repoGitDir(historyRoot, repo));
        await writeFile(join(dir, "file.txt"), `${repo} v1\n`);
        await writeFile(join(dir, ".gitignore"), "node_modules/\n");
        await commitAll(dir, `${repo} v1`);
    }
    await ensureRootRepo(workspace, historyRoot);
    await writeFile(join(work, "notes.md"), "workspace notes\n");
    await commitAll(work, "baseline");
    let ops: string[] = [];
    const counting: GitRunner = (cwd, args, env) => {
        const at = args.indexOf("worktree");
        if (at >= 0) {
            ops.push(`${args[at + 1] ?? ""} ${cwd === work ? "root" : cwd.slice(work.length + 1)}`);
        }
        return defaultGit(cwd, args, env);
    };
    const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
    const worktrees = createAgentWorktrees(
        {
            workspace,
            worktreesRoot: join(historyRoot, "worktrees"),
            historyRoot,
            isolation: isolationOf(work, historyRoot),
            logger,
            perf: createPerfTracker(logger),
            historySpace: roomyDisk,
        },
        counting,
    );
    return {
        work,
        historyRoot,
        worktrees,
        worktreeOps: () => {
            const taken = ops.toSorted();
            ops = [];
            return taken;
        },
    };
};

/** `ensure` for a conversation that opens repositories as it goes, on what it works in now. */
export const ensureFor = (
    worktrees: AgentWorktrees,
    id: string,
    recorded: readonly { readonly repo: string; readonly base: string }[],
    targets: readonly string[] | undefined,
    base?: readonly { readonly repo: string; readonly base: string }[],
): ReturnType<AgentWorktrees["ensure"]> => worktrees.ensure(id, recorded, base, true, undefined, undefined, undefined, undefined, undefined, targets);
