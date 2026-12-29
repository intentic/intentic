import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import type { Services } from "../../composition.js";
import { isAncestor } from "../../git/feed/ancestry.js";
import type { IsolatedAgent } from "../registry/agents-store.js";
import { landMarksOf } from "../registry/land-marks.js";
import type { LandOutcome } from "./land.js";

// A RESOLVE THAT CLASHED AGAIN, OR ONE THAT DID NOT TAKE. A resolve turn's own clash was never handed back to it, so that a
// clash no resolve clears could not loop. On 2026-12-29 one rebased a README as asked and, in the four minutes that took,
// two other conversations landed work in nine other files: the agent had done its part, and the card asked a person
// for the next resolve in a sandbox that lands everything by itself. The two are told apart by git, not by counting:
// the resolve took when the branch now holds the commit it clashed with then, and the clash is new when the files it is
// about changed on that line since. Every round so needs both the last clash resolved and the line moved again under
// the same files, which nothing but other people's landed work does.

type Anew = Pick<LandOutcome, "conflicts" | "clashed">;

const agentPaths = (conflict: LandConflict): string[] => conflict.paths.flatMap(({ path, reason }) => (reason === "workspace" ? [] : [path]));

const changedBetween = async (dir: string, from: string, to: string, paths: readonly string[], git: GitRunner): Promise<boolean> => {
    if (from === to || paths.length === 0) {
        return false;
    }
    const { stdout } = await git(dir, ["diff", "--name-only", "--no-renames", from, to, "--", ...paths]);
    return stdout.trim() !== "";
};

/**
 * Whether what refused a resolve turn's land is a clash that turn was never asked about. `before` is the record as it
 * stood when the land began, whose marks say what the clash it was sent for was with. False wherever that cannot be read:
 * the clash then waits on its card, as one that outlived its resolve does.
 */
export const clashesAnew = async (
    worktrees: Pick<Services["agentWorktrees"], "worktreeDir">,
    before: Pick<IsolatedAgent, "id" | "landMarks">,
    { conflicts = [], clashed = [] }: Anew,
    git: GitRunner = defaultGit,
): Promise<boolean> => {
    const asked = landMarksOf(before).clashed;
    if (asked === undefined || conflicts.length === 0) {
        return false;
    }
    const anew = await Promise.all(
        conflicts.map(async (conflict) => {
            const was = asked.find(({ repo }) => repo === conflict.repo)?.onto;
            const now = clashed.find(({ repo }) => repo === conflict.repo)?.onto;
            if (was === undefined || now === undefined) {
                // A repo that merged when the turn was sent clashes for the first time.
                return now !== undefined;
            }
            const dir = worktrees.worktreeDir(before.id, conflict.repo);
            return (await isAncestor(dir, was, "HEAD", git)) && (await changedBetween(dir, was, now, agentPaths(conflict), git).catch(() => false));
        }),
    );
    return anew.every(Boolean);
};
