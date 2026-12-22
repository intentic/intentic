import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { errorMessage } from "@intentic/base/errors";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { headSha } from "../../git/changes/changes.js";
import { ownerStamp } from "../../seams/workload-stamp.js";

// A manifest edit and its lockfile must leave the worktree in the same patch: reconciled here, before the land commits
// the remainder, for a turn that edited a manifest by hand rather than through its package manager. Runs only when the
// delta changed a manifest without the lockfile; best-effort, pnpm only.

export const LOCKFILE = "pnpm-lock.yaml";
const MANIFEST = /(^|\/)(package\.json|pnpm-workspace\.yaml)$/;
// A resolution reads the registry for whatever is new; three minutes is far past what one manifest edit costs.
const RESOLVE_TIMEOUT_MS = 180_000;

// What the resolution did; a failure carries pnpm's own reason, since the land goes ahead without the lockfile.
export type LockfileReconciliation = { readonly outcome: "current" | "regenerated" } | { readonly outcome: "failed"; readonly reason: string };

export type InstallRunner = (dir: string) => Promise<void>;

// `owner` is the conversation landing: the resolution is its work, counted on its card (ownerStamp, by name alone).
export const lockfileInstall =
    (owner?: string): InstallRunner =>
    async (dir) => {
        const env: NodeJS.ProcessEnv = { ...process.env, CI: "1", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" };
        if (owner !== undefined) {
            Object.assign(env, ownerStamp(owner));
        }
        await promisify(execFile)("pnpm", ["install", "--lockfile-only", "--ignore-scripts"], {
            cwd: dir,
            timeout: RESOLVE_TIMEOUT_MS,
            env,
            maxBuffer: 16 * 1024 * 1024,
        });
    };

const defaultInstall: InstallRunner = lockfileInstall();

// Every path the delta touches: the dirty tree, plus what the commits since `from` changed.
const changedPaths = async (dir: string, from: string | undefined, git: GitRunner): Promise<string[]> => {
    const status = await git(dir, ["status", "--porcelain", "--untracked-files=all"]);
    const dirty = status.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => line.slice(3).trim().split(" -> ").at(-1) ?? "");
    // Most repos of a composition stand on the commit they are measured from: nothing was committed there to list.
    const committed =
        from === undefined || from === (await headSha(dir, git))
            ? []
            : await git(dir, ["diff", "--name-only", from, "HEAD"])
                  .then((result) => result.stdout.split("\n").filter(Boolean))
                  .catch(() => []);
    return [...dirty, ...committed];
};

// Whether the delta changed a manifest without changing the lockfile beside it.
export const lockfileBehind = async (dir: string, from: string | undefined, git: GitRunner = defaultGit): Promise<boolean> => {
    if (!existsSync(join(dir, LOCKFILE))) {
        return false;
    }
    const changed = await changedPaths(dir, from, git);
    return changed.some((path) => MANIFEST.test(path)) && !changed.includes(LOCKFILE);
};

export const reconcileLockfile = async (
    dir: string,
    from: string | undefined,
    git: GitRunner = defaultGit,
    install: InstallRunner = defaultInstall,
): Promise<LockfileReconciliation> => {
    if (!(await lockfileBehind(dir, from, git))) {
        return { outcome: "current" };
    }
    try {
        await install(dir);
        return { outcome: "regenerated" };
    } catch (error) {
        return { outcome: "failed", reason: errorMessage(error) };
    }
};
