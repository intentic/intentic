import { type GitRunner, politeGit } from "@intentic/base/git";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { EMPTY_TREE } from "../../workspace/layout/git-layout.js";
import { identity } from "../git.js";
import { moveOnto, putAwayBranch } from "./lost-gitlinks.js";

// A SUBMODULE'S BRANCH THAT SAYS EVERY FILE WAS DELETED, PUT BACK. Until 2026-12-26 rebuilding a retired conversation left
// the checkout of a submodule without its files, and the sync before the turn committed that
// (conversations/worktrees/lifecycle/rebuilt-checkout.ts). The work is whole in the commit before, since retiring commits
// it first, but landing the branch would delete the repository.
//
// Told by a tip that holds nothing at all and by whose commit it is: the daemon's own of what a checkout held, titled
// `Agent: `, never one the conversation made itself. An agent that emptied a submodule on purpose and left that to the
// daemon to commit reads the same and gets its files back too, which it can delete again; the other way round nobody could
// tell what the land took. Nothing on the branch is rewritten: one commit on top holds the files again.

/**
 * Puts the files of the commit before back on top of a conversation's branch whose tip is the daemon's commit of an empty
 * checkout; answers whether it did. `since` is where its last land left it, which stays. The caller holds the repo's lock
 * and knows no checkout stands on the branch, whose index and files would otherwise be left behind its tip.
 */
export const restoreEmptiedTree = async (main: string, branch: string, since: string, git: GitRunner = politeGit): Promise<boolean> => {
    const put = await putAwayBranch(main, branch, git);
    if (put === undefined || put.tip === since) {
        return false;
    }
    const { stdout } = await git(main, ["log", "-1", "--format=%T%x00%ae%x00%s%x00%P", put.tip]);
    const [tree, author, subject = "", parents = ""] = stdout.trim().split("\0");
    if (tree !== EMPTY_TREE || author !== AGENT_GIT_AUTHOR.email || !subject.startsWith("Agent: ") || !/^[0-9a-f]+$/u.test(parents)) {
        return false;
    }
    const before = (await git(main, ["rev-parse", `${parents}^{tree}`])).stdout.trim();
    if (before === EMPTY_TREE) {
        return false;
    }
    const message = "Agent: put back every file, which a rebuilt checkout was missing";
    const healed = (await git(main, [...identity(AGENT_GIT_AUTHOR), "commit-tree", before, "-p", put.tip, "-m", message])).stdout.trim();
    await moveOnto(main, put, healed, "files of a rebuilt checkout put back", git);
    return true;
};
