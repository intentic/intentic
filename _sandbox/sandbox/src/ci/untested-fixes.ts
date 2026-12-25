import { join } from "node:path";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { CONVERSATION_TRAILER } from "../git-identity.js";

/* WHICH OF A FIX AGENT'S COMMITS A RUN DID NOT TEST (POST /ci/runs/untested). 2026-12-25: a run of main takes up to 45
   minutes, so while one agent owned main's failure overnight, 11 of the 40 failures it was sent came from runs at commits
   older than a fix it had already landed, and most of those turns ended on "my last fix already covers this". Its work
   lands under the sandbox's own commit, so the sha it wrote is not the one on main: the trailer the land writes names it
   instead. */

export interface UntestedAsk {
    readonly repo: string;
    // The repository's main line, as the remote's branches are named.
    readonly branches: readonly string[];
    readonly sha: string;
    readonly conversations: readonly string[];
    readonly pushed?: string | undefined;
}

export interface UntestedFix {
    readonly sha: string;
    readonly at: number;
}

// Whether the clone has the run's commit: one pushed from elsewhere is there only after the next fetch, and without it
// every commit would read as untested.
const has = (dir: string, sha: string, git: GitRunner): Promise<boolean> =>
    git(dir, ["cat-file", "-e", `${sha}^{commit}`]).then(
        () => true,
        () => false,
    );

/** The conversations' commits on the main line, the clone's own or the remote's as last fetched, that `sha` does not
 *  contain, newest first; none when the clone has no such commit. */
export const untestedFixes = async (root: string, ask: UntestedAsk, git: GitRunner = defaultGit): Promise<UntestedFix[]> => {
    const dir = ask.repo === "root" ? root : join(root, ask.repo);
    if (!(await has(dir, ask.sha, git))) {
        return [];
    }
    const { stdout } = await git(dir, [
        "log",
        // The author's date: a rebase of the main line onto the remote's moves the committer's.
        `--format=%H%x09%at%x09%(trailers:key=${CONVERSATION_TRAILER},valueonly,separator=%x2c)`,
        // A branch of the main line the remote does not have.
        "--ignore-missing",
        "HEAD",
        ...ask.branches.map((branch) => `refs/remotes/origin/${branch}`),
        `^${ask.sha}`,
        "--",
    ]);
    const conversations = new Set(ask.conversations);
    return stdout
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => line.split("\t"))
        .filter(([sha = "", , by = ""]) => (ask.pushed !== undefined && sha.startsWith(ask.pushed)) || by.split(",").some((id) => conversations.has(id.trim())))
        .map(([sha = "", at = "0"]) => ({ sha, at: Number(at) * 1000 }));
};
