import type { RunnerIdentity } from "../runner-identity.js";
import { deliveredRef, git, MIRRORED_REF, PARENT_MAIN_REF, PARENT_TURN_REF, rescuePrefix } from "./mirror-git.js";

/** The refs a sync moves in one repo of the mirror, as its git dir holds them now: a commit each, empty where there is none. */
export interface Standing {
    // The parent's main line as last fetched, the one this copy's working dir was last moved to, and its own branch of that
    // name, with whether that is what the working dir has checked out.
    readonly parentMain: string;
    readonly mirrored: string;
    readonly main: string;
    readonly onMain: boolean;
    // The conversation branch last fetched here, whichever conversation's it was.
    readonly parentTurn: string;
    // This conversation's own branch, and what the parent last had of it.
    readonly branch: string;
    readonly delivered: string;
    // Whether an older build set work of this conversation aside here (rescuePrefix).
    readonly rescues: boolean;
}

export interface StandingOf {
    readonly mainBranch: string;
    // Whose branch to look for; absent for a sync of the main lines alone.
    readonly turn?: { readonly branch: string; readonly conversationId: string } | undefined;
}

/**
 * Everything a pull asks of one repo before it knows whether there is anything to do, in one git run. A pull of eleven
 * repos nothing had moved in ran 154 gits to find that out, and this is eleven (2026-12-28).
 */
export const standingIn = async (identity: RunnerIdentity, gitDir: string, { mainBranch, turn }: StandingOf): Promise<Standing> => {
    const main = `refs/heads/${mainBranch}`;
    const branch = turn === undefined ? undefined : `refs/heads/${turn.branch}`;
    const delivered = turn === undefined ? undefined : deliveredRef(turn.conversationId);
    const rescues = turn === undefined ? undefined : rescuePrefix(turn.conversationId);
    const asked = [PARENT_MAIN_REF, PARENT_TURN_REF, MIRRORED_REF, main, branch, delivered, rescues].filter((ref) => ref !== undefined);
    // Named by environment: found from inside a folder that is no git dir, git would answer for the repository around it.
    const listed = await git(identity, gitDir, ["for-each-ref", "--format=%(HEAD)%(objectname) %(refname)", ...asked], { env: { GIT_DIR: gitDir } });
    const refs = new Map<string, { readonly sha: string; readonly checkedOut: boolean }>();
    // The first line of what `git` answers has lost the blank an unchecked-out ref starts with.
    for (const line of listed.split("\n")) {
        const [, head, sha, ref] = /^([* ]?)([0-9a-f]+) (.+)$/.exec(line) ?? [];
        if (sha !== undefined && ref !== undefined) {
            refs.set(ref, { sha, checkedOut: head === "*" });
        }
    }
    const at = (ref: string | undefined): string => (ref === undefined ? "" : (refs.get(ref)?.sha ?? ""));
    return {
        parentMain: at(PARENT_MAIN_REF),
        mirrored: at(MIRRORED_REF),
        main: at(main),
        onMain: refs.get(main)?.checkedOut === true,
        parentTurn: at(PARENT_TURN_REF),
        branch: at(branch),
        delivered: at(delivered),
        rescues: rescues !== undefined && [...refs.keys()].some((ref) => ref.startsWith(rescues)),
    };
};

/** Whether this copy's working dir was left on the parent's main line as last fetched, its git dir alone asked. */
export const onParentMain = ({ parentMain, mirrored, main, onMain }: Standing): boolean =>
    parentMain !== "" && mirrored === parentMain && main === parentMain && onMain;
