import type { Logger } from "pino";
import { pathExists } from "@intentic/base/fs";
import { type Chore, DAY_MS } from "../../system/chore-clock.js";
import { spawnAs } from "../../workload/workload-class.js";
import { nixProfilePath } from "./nix-profile.js";

// THE NIX STORE CLEANED DAILY (2026-12-22): `environment nix clean` (bin/environment-nix.mjs), which keeps the profile's
// current generation alone and has Nix delete what nothing refers to. In a child at the command class's low CPU and IO
// priority, since a store of tens of gigabytes is hundreds of thousands of files; it takes the CLI's own lock, so it waits
// for a switch under way and a switch waits for it.

interface NixCleaned {
    readonly code: number;
    // The command's last line: what it kept and freed, or why it stopped.
    readonly said: string;
}

const runClean = (workspaceRoot: string): Promise<NixCleaned> =>
    new Promise((resolve) => {
        const child = spawnAs({ class: "command" }, "environment", ["nix", "clean"], {
            cwd: workspaceRoot,
            env: { ...process.env, WORKSPACE_ROOT: workspaceRoot },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let said = "";
        const keep = (chunk: Buffer): void => {
            said = `${said}${chunk.toString()}`.slice(-2000);
        };
        child.stdout?.on("data", keep);
        child.stderr?.on("data", keep);
        child.once("error", (error) => resolve({ code: 127, said: error.message }));
        child.once("close", (code) => resolve({ code: code ?? 1, said: said.trim().split("\n").at(-1) ?? "" }));
    });

export const nixCleanChore = ({ workspaceRoot, logger }: { readonly workspaceRoot: string; readonly logger: Pick<Logger, "info" | "warn"> }): Chore => ({
    name: "nix-clean",
    everyMs: DAY_MS,
    run: async () => {
        // No profile to keep is nothing to clean.
        if (!(await pathExists(nixProfilePath()))) {
            return;
        }
        const { code, said } = await runClean(workspaceRoot);
        if (code === 0) {
            logger.info({ said }, "storage: cleaned the Nix store");
        } else {
            logger.warn({ code, said }, "storage: could not clean the Nix store");
        }
    },
});
