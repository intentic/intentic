import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import type { Logger } from "pino";
import type { Services } from "../../../composition.js";
import { restoreLostGitlinks } from "../../../git/gitlinks/lost-gitlinks.js";
import { type IsolatedAgent, isIsolated } from "../../registry/agents-store.js";

// Conversations whose put-away branch says it deleted a submodule it never touched (git/gitlinks/lost-gitlinks.ts), each
// repaired once as the sandbox starts: afterwards the branch holds nothing past its last land, so its card reads landed
// again, with no press. Only a branch no checkout stands on: one still checked out commits its remainder the way that no
// longer loses them, and moving a branch under its checkout would leave the files behind it. A runner's conversation has
// a mirror here that the runner itself writes.

type RepairServices = Pick<Services, "agents" | "agentWorktrees" | "conversations">;

const repairOne = (services: RepairServices, entry: IsolatedAgent, repo: string): Promise<readonly string[]> => {
    const { agentWorktrees, agents, conversations } = services;
    // The land's own order, its lock and then the repo's (child-checkout-retirement.ts), both read again under them: a
    // message may have brought the checkout back, and a land may have moved what counts as landed.
    return conversations.withLandLock(entry.id, () =>
        agentWorktrees.withRepoLock(repo, async () => {
            const now = agents.entry(entry.id);
            const composed = now !== undefined && isIsolated(now) ? now.placement.repos.find((carried) => carried.repo === repo) : undefined;
            if (composed === undefined || (await pathExists(agentWorktrees.worktreeDir(entry.id, repo)))) {
                return [];
            }
            return restoreLostGitlinks(agentWorktrees.mainDir(repo), entry.placement.branch, composed.landedTip ?? composed.base);
        }),
    );
};

/** Repairs every put-away conversation on the board, one at a time. Never throws: a branch it could not repair stays as
 *  it was and is looked at again next start. */
export const restoreLostSubmodules = async (services: RepairServices, logger: Logger): Promise<void> => {
    const declaring = new Map<string, boolean>();
    const declares = async (repo: string): Promise<boolean> => {
        const known = declaring.get(repo) ?? (await pathExists(join(services.agentWorktrees.mainDir(repo), ".gitmodules")));
        declaring.set(repo, known);
        return known;
    };
    let repaired = 0;
    for (const { id } of services.agents.list()) {
        const entry = services.agents.entry(id);
        if (entry === undefined || !isIsolated(entry) || entry.placement.runner !== undefined) {
            continue;
        }
        for (const { repo } of entry.placement.repos) {
            try {
                const paths = (await declares(repo)) ? await repairOne(services, entry, repo) : [];
                if (paths.length > 0) {
                    repaired += 1;
                    logger.info({ conversationId: id, repo, paths }, "agents: submodules its branch had lost with its checkout are recorded again");
                }
            } catch (error) {
                logger.warn({ err: error, conversationId: id, repo }, "agents: submodules its branch lost could not be recorded again");
            }
        }
    }
    if (repaired > 0) {
        await services.agents.refreshStandings().catch((error: unknown) => logger.warn({ err: error }, "agents: standings not read again after the repair, the next change reads them"));
    }
};
