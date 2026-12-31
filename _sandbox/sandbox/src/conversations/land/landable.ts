import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { mainLineStanding, OffMainLineError } from "../../git/main-line-lock.js";
import { standsOnMainLine } from "../../git/main-line-tip.js";
import type { IsolatedAgent } from "../registry/agents-store.js";
import type { AgentWorktrees } from "../worktrees/worktrees.js";
import { assertLinked } from "../worktrees/checkout-link.js";
import { branchOf } from "./branch/branch-repos.js";

// The stops a land makes before it reads anything, each with a plain reason the card keeps (land-failure.ts): a
// conversation's checkout that no longer shares its repository's objects (checkout-link.ts), and a shared checkout
// someone moved off its main line anyway (git/main-line-lock.ts). Written into as it stands, the second would put the
// work on whatever branch it was moved to, uncommitted, and measured against the wrong line; it waits instead until the
// checkout is back, which the Changes view offers. Asked only of the trees the land writes into: a parent's checkout is
// the parent's own business, and a repo started from a branch lands onto that branch's checkout (branch-land.ts).
export const assertLandable = async (
    worktrees: Pick<AgentWorktrees, "relink" | "mainDir" | "healShared">,
    entry: IsolatedAgent,
    into: string | undefined,
    git: GitRunner = defaultGit,
): Promise<void> => {
    await assertLinked(worktrees, entry.id, entry.placement.repos);
    if (into === undefined) {
        await assertOnMainLine(worktrees, entry, git);
    }
};

/** Refuses to write a conversation's repos into shared checkouts that were moved off their main line. */
export const assertOnMainLine = async (worktrees: Pick<AgentWorktrees, "mainDir" | "healShared">, entry: IsolatedAgent, git: GitRunner = defaultGit): Promise<void> => {
    if ((entry.placement.branches?.length ?? 0) > 0) {
        return;
    }
    const strayed = await Promise.all(
        entry.placement.repos.map(async ({ repo }) => {
            const main = worktrees.mainDir(repo);
            // A vanished main checkout is the land's own conflict to report (land.ts planRepo). The cheap read, asked of every
            // repo at every land; git's own answer below, only where it says no.
            return branchOf(entry.placement, repo) === undefined && (await pathExists(join(main, ".git"))) && !(await standsOnMainLine(main, git));
        }),
    );
    for (const { repo } of entry.placement.repos.filter((_, index) => strayed[index] === true)) {
        const main = worktrees.mainDir(repo);
        const standing = await mainLineStanding(main, git);
        if (!standing.on && standing.locked !== undefined) {
            // A shared checkout linked into a worktree's record was moved by git, not by a person: undone here, and the
            // land goes on when that put it back on its line (workspace/layout/worktree-links.ts).
            if ((await worktrees.healShared([repo])).length > 0 && (await mainLineStanding(main, git)).on) {
                continue;
            }
            throw new OffMainLineError(repo, standing.locked, standing.current);
        }
    }
};
