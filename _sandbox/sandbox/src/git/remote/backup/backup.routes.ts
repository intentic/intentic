import { ORPCError } from "@orpc/server";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import type { gitImplementer } from "../../index.routes.js";
import type { PushRuns } from "../../ops/push-run.js";

// The backup routes (git.contract.ts `backup`, `backupNow`, `backupAllow`) and the Push button's own route, which goes
// through the backup engine (backup-status.ts) for the main tree so a push while hands-off passes the same gates an
// automatic one does. Apart from git.routes.ts as index.routes.ts is; spread into its router. Only the main tree backs up:
// a view of an agent's checkout answers NOT_FOUND here, and its Push button keeps its own push runs.

type GitImplementer = ReturnType<typeof gitImplementer>;

export interface BackupRouteDeps {
    readonly services: Pick<Services, "backup">;
    // Resolves and heals a repo id, NOT_FOUND for an unknown one.
    readonly repoDir: (repo: string) => Promise<string>;
    // The push runs this view's Push button uses: the daemon's own for the main tree, the view's for a view.
    readonly pushRuns: PushRuns;
    // Whether these routes serve a view of another checkout rather than the main tree.
    readonly inView: boolean;
}

const mainTreeOnly = (inView: boolean): void => {
    if (inView) {
        throw new ORPCError("NOT_FOUND", { message: "only the main tree is backed up" });
    }
};

export const backupRoutes = (i: GitImplementer, { services, repoDir, pushRuns, inView }: BackupRouteDeps) => ({
    backup: i.backup.handler(() => {
        mainTreeOnly(inView);
        return services.backup.status();
    }),
    // Answers at once; the save and the sends go on behind it, and `backup` reads their verdict.
    backupNow: i.backupNow.handler(async ({ input, context }) => {
        mainTreeOnly(inView);
        if (input.repo !== undefined) {
            await repoDir(input.repo);
        }
        return services.backup.now(input.repo === undefined ? undefined : [input.repo], context.identity);
    }),
    backupAllow: i.backupAllow.handler(async ({ input, context }) => {
        mainTreeOnly(inView);
        await repoDir(input.repo);
        services.backup.allow(input.repo, input.through, context.identity);
        return { ok: true as const };
    }),
    // A push run (git/ops/push-run.ts), watched in its terminal and polled with pushState; outside the repo lock, writing
    // no file. A gate holding it (hands-off only) is a CONFLICT naming what it found, and the backup status shows it.
    push: i.push.handler(async ({ input, context }) => {
        const dir = await repoDir(input.repo);
        const options = { ...opt("branch", input.branch), ...opt("by", context.identity), sentBy: "push" as const };
        if (inView) {
            await pushRuns.start(input.repo, dir, options);
            return { ok: true as const };
        }
        const outcome = await services.backup.push(input.repo, dir, options);
        if (outcome.status === "held") {
            throw new ORPCError("CONFLICT", { message: `Not sent: ${outcome.problem.reason}` });
        }
        return { ok: true as const };
    }),
});
