import { mkdir, open, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { HISTORY_ROOT } from "@intentic/constants";
import { spawnAs } from "../../workload/workload-class.js";
import { declaredNixPackages, nixPackagesPath, nixProfilePackages } from "./nix-profile.js";

/* A RUNNER'S NIX PROFILE CATCHES UP WITH ITS PARENT'S DECLARATION (2026-12-15). A sandbox builds its profile when an
   agent runs `environment nix add`, and again at boot when the store arrived without it (docker-entrypoint.sh,
   `environment nix boot`). A runner does neither on time: its declaration, .intentic/config/nix/ on main, reaches it by a
   pull from its parent, so a fresh runner boots with no declaration at all, and a package the parent adds later reaches
   the runner's files but never its profile until the container restarts. Meanwhile the runner reports a profile without
   the parent's packages and gets no work nobody placed (nix-runner-gap.ts). So after each pull the runner compares what
   the declaration names with what its profile carries and, when the profile lacks one, starts `environment nix restore`
   in the background, which rebuilds it under the CLI's own lock and logs where the boot's rebuild does.

   One attempt per declaration a daemon sees: a build that fails, or a store this container cannot use, is not retried on
   every turn's pull; a new declaration, or the next start's boot, tries again. */

// Where the boot's background rebuild logs (bin/environment-nix-store.mjs RESTORE_LOG), so a person finds both in one.
const restoreLog = (): string => process.env["INTENTIC_NIX_RESTORE_LOG"] ?? join(HISTORY_ROOT, "logs/environment-nix-restore.log");

export interface NixCatchUpDeps {
    readonly workspaceRoot: string;
    // The attributes the profile carries, undefined for no profile (nix-profile.ts nixProfilePackages).
    readonly profile?: () => Promise<readonly string[] | undefined>;
    // Runs the rebuild to its end; the real one is `environment nix restore` in the workspace, logged to the restore log.
    readonly restore?: (workspaceRoot: string) => Promise<void>;
}

const runRestore = async (workspaceRoot: string): Promise<void> => {
    const log = restoreLog();
    await mkdir(dirname(log), { recursive: true });
    const handle = await open(log, "a");
    try {
        const child = spawnAs({ class: "install" }, "environment", ["nix", "restore"], {
            cwd: workspaceRoot,
            env: { ...process.env, WORKSPACE_ROOT: workspaceRoot },
            stdio: ["ignore", handle.fd, handle.fd],
        });
        await new Promise<void>((settle) => {
            child.once("error", () => settle());
            child.once("exit", () => settle());
        });
    } finally {
        await handle.close();
    }
};

/** The declared attributes the profile lacks: all of them without a profile, none when nothing is declared. Pure. */
const nixLacking = (declared: readonly string[], profile: readonly string[] | undefined): string[] => {
    const has = new Set(profile ?? []);
    return declared.filter((attr) => !has.has(attr));
};

/**
 * What a runner calls after a pull: starts the profile's rebuild when the declaration names packages it lacks, at most
 * once per declaration and never twice at once. Resolves once it decided, not when the rebuild ends; never throws.
 */
export const createNixCatchUp = (deps: NixCatchUpDeps): (() => Promise<void>) => {
    let tried: string | undefined;
    let running = false;
    return async () => {
        if (running) {
            return;
        }
        // allow(silent-catch): a workspace with no declaration has nothing to catch up with.
        const text = await readFile(nixPackagesPath(deps.workspaceRoot), "utf8").catch(() => undefined);
        if (text === undefined || text === tried) {
            return;
        }
        // allow(silent-catch): a profile that cannot be read is taken as none, which the restore itself decides on again.
        const profile = await (deps.profile ?? nixProfilePackages)().catch(() => undefined);
        if (nixLacking(declaredNixPackages(text), profile).length === 0 || running) {
            return;
        }
        tried = text;
        running = true;
        void (deps.restore ?? runRestore)(deps.workspaceRoot)
            // allow(silent-catch): the rebuild logs its own failure to the restore log; the runner's facts say the rest.
            .catch(() => undefined)
            .finally(() => {
                running = false;
            });
    };
};
