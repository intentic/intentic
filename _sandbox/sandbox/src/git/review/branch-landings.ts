import { defaultGit, type GitRunner } from "@intentic/base/git";
import { ConversationIdSchema } from "@intentic/sandbox-contract/schemas/agent";
import type { BranchLanding, BranchLandings } from "@intentic/sandbox-contract/schemas/git/branch-landings";
import { ORPCError } from "@orpc/server";
import { CONVERSATION_TRAILER } from "../../git-identity.js";
import { opt } from "../../opt.js";
import { isAncestor } from "../feed/ancestry.js";
import { lockedBranchOf } from "../main-line-lock.js";

const PAGE_SIZE = 50;

export const branchLandings = async (dir: string, main: string, before?: string, git: GitRunner = defaultGit): Promise<BranchLandings> => {
    const mainBranch = await lockedBranchOf(main, git);
    if (mainBranch === undefined) {
        throw new ORPCError("PRECONDITION_FAILED", { message: "this repository has no main line to compare with" });
    }
    const head = (await git(dir, ["rev-parse", "HEAD"])).stdout.trim();
    if (before !== undefined && !(await isAncestor(dir, before, head, git))) {
        throw new ORPCError("PRECONDITION_FAILED", { message: "the branch was rewritten; refresh its landings before continuing" });
    }
    const mainHead = (await git(main, ["rev-parse", `refs/heads/${mainBranch}`])).stdout.trim();
    // NUL cannot occur in a commit message, so subjects and trailer values cannot split a record.
    const format = `%H%x00%h%x00%ct%x00%(trailers:key=${CONVERSATION_TRAILER},valueonly)%x00%s`;
    const { stdout } = await git(dir, [
        "log", "--first-parent", "-z", `--format=${format}`, `--max-count=${PAGE_SIZE + 1}`,
        `--grep=^${CONVERSATION_TRAILER}: `, ...(before === undefined ? [] : ["--skip=1"]),
        `${mainHead}..${before ?? head}`, "--",
    ]);
    const fields = stdout.split("\0");
    const records = Array.from({ length: Math.floor(fields.length / 5) }, (_, index) => fields.slice(index * 5, index * 5 + 5));
    const commits = records.slice(0, PAGE_SIZE).flatMap(([sha = "", short = "", at, conversation, subject = ""]): BranchLanding[] => {
        const agent = ConversationIdSchema.safeParse(conversation?.trim());
        return agent.success ? [{ sha, short, at: Number(at) * 1000, agent: agent.data, subject }] : [];
    });
    return { mainBranch, commits, ...opt("next", records.length > PAGE_SIZE ? records[PAGE_SIZE - 1]?.[0] : undefined) };
};
