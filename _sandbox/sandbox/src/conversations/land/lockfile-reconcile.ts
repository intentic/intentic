import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { errorMessage } from "@intentic/base/errors";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { materializedPaths } from "../../git/changes/changes-porcelain.js";
import { ownerStamp } from "../../seams/workload-stamp.js";

// A manifest edit and its lockfile must reach the main tree in the same patch: reconciled here, before the land measures
// it, for a turn that edited a manifest by hand rather than through its package manager. Runs only when the delta changed
// a manifest without the lockfile; best-effort, pnpm only.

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

// Whether the delta from `from` to `tip`, the checkout's own commits, changed a manifest without the lockfile beside it.
// Read between commits, once the land has captured what the checkout held (2026-12-22): asked of the working tree, it
// spent a status of its own over every file of the checkout right before the capture asked for the same one.
export const lockfileBehind = async (dir: string, from: string, tip: string, git: GitRunner = defaultGit): Promise<boolean> => {
    // Most repos of a composition stand on the commit they are measured from.
    if (from === tip || !existsSync(join(dir, LOCKFILE))) {
        return false;
    }
    const changed = await git(dir, ["diff", "--name-only", "--no-renames", "-z", from, tip])
        .then((result) => materializedPaths(result.stdout))
        // allow(silent-catch): a delta git cannot list is left as it is; the plan reads it next, and says what is wrong.
        .catch((): string[] => []);
    return changed.some((path) => MANIFEST.test(path)) && !changed.includes(LOCKFILE);
};

export const reconcileLockfile = async (
    dir: string,
    from: string,
    tip: string,
    git: GitRunner = defaultGit,
    install: InstallRunner = defaultInstall,
): Promise<LockfileReconciliation> => {
    if (!(await lockfileBehind(dir, from, tip, git))) {
        return { outcome: "current" };
    }
    try {
        await install(dir);
        return { outcome: "regenerated" };
    } catch (error) {
        return { outcome: "failed", reason: errorMessage(error) };
    }
};
