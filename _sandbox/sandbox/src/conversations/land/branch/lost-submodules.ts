import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { politeGit } from "@intentic/base/git";
import type { Logger } from "pino";
import type { Services } from "../../../composition.js";
import { type BranchStand, restoreEmptiedTree } from "../../../git/gitlinks/emptied-submodule.js";
import { submodulePaths } from "../../../git/gitlinks/gitlinks.js";
import { restoreLostGitlinks, restoreMovedGitlinks } from "../../../git/gitlinks/lost-gitlinks.js";
import { ROOT_REPO } from "../../../workspace/layout/repo-discovery.js";
import { type IsolatedAgent, isIsolated } from "../../registry/agents-store.js";

// Conversations whose put-away branch says it deleted a submodule it never touched, or moved one's pointer to a commit of
// its own (git/gitlinks/lost-gitlinks.ts), or deleted every file inside one (git/gitlinks/emptied-submodule.ts), each
// repaired once as the sandbox starts: afterwards the branch holds only what the conversation wrote, so a card with
// nothing past its last land reads landed again, with no press. Only a branch no checkout stands on: one still checked out
// commits its remainder the way that no longer records either, and moving a branch under its checkout would leave the
// files behind it. A runner's conversation has a mirror here that the runner itself writes.

type RepairServices = Pick<Services, "agents" | "agentWorktrees" | "conversations">;

// What `repair` answers for one repo's branch, undefined where a checkout stands on it or the conversation let it go.
const repaired = <T>(
    services: RepairServices,
    entry: IsolatedAgent,
    repo: string,
    repair: (main: string, branch: string, stand: BranchStand) => Promise<T>,
): Promise<T | undefined> => {
    const { agentWorktrees, agents, conversations } = services;
    // The land's own order, its lock and then the repo's (child-checkout-retirement.ts), both read again under them: a
    // message may have brought the checkout back, and a land may have moved what counts as landed.
    return conversations.withLandLock(entry.id, () =>
        agentWorktrees.withRepoLock(repo, async () => {
            const now = agents.entry(entry.id);
            const composed = now !== undefined && isIsolated(now) ? now.placement.repos.find((carried) => carried.repo === repo) : undefined;
            if (composed === undefined || (await pathExists(agentWorktrees.worktreeDir(entry.id, repo)))) {
                return undefined;
            }
            const stand = { since: composed.landedTip ?? composed.base, base: composed.base, startedAt: entry.createdAt };
            return repair(agentWorktrees.mainDir(repo), entry.placement.branch, stand);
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
    // The nested repos root records as submodules: the only ones a rebuild emptied.
    const submodules = await submodulePaths(services.agentWorktrees.mainDir("root"), politeGit).catch((error: unknown) => {
        logger.warn({ err: error }, "agents: the workspace's submodules could not be read, none is looked at for lost files");
        return new Set<string>();
    });
    let count = 0;
    for (const { id } of services.agents.list()) {
        const entry = services.agents.entry(id);
        if (entry === undefined || !isIsolated(entry) || entry.placement.runner !== undefined) {
            continue;
        }
        for (const { repo } of entry.placement.repos) {
            try {
                if (submodules.has(repo) && (await repaired(services, entry, repo, restoreEmptiedTree)) === true) {
                    count += 1;
                    logger.info({ conversationId: id, repo }, "agents: every file its branch had lost with a rebuilt checkout is back on it");
                }
                const paths = ((await declares(repo)) ? await repaired(services, entry, repo, (main, branch, { since }) => restoreLostGitlinks(main, branch, since)) : undefined) ?? [];
                if (paths.length > 0) {
                    count += 1;
                    logger.info({ conversationId: id, repo, paths }, "agents: submodules its branch had lost with its checkout are recorded again");
                }
                // Only root's submodules are nested repositories a conversation has checkouts of; elsewhere a moved
                // pointer is what the conversation wrote.
                const moved = (repo === ROOT_REPO && submodules.size > 0 ? await repaired(services, entry, repo, restoreMovedGitlinks) : undefined) ?? [];
                if (moved.length > 0) {
                    count += 1;
                    logger.info({ conversationId: id, repo, paths: moved }, "agents: submodule pointers only its own checkout had moved are back where they were");
                }
            } catch (error) {
                logger.warn({ err: error, conversationId: id, repo }, "agents: what its branch lost with its checkout could not be put back");
            }
        }
    }
    if (count > 0) {
        await services.agents.refreshStandings().catch((error: unknown) => logger.warn({ err: error }, "agents: standings not read again after the repair, the next change reads them"));
    }
};
