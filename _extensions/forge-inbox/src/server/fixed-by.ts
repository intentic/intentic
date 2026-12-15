import type { FixedBy } from "../wire.js";

/* WHICH COMMIT SAYS IT FIXES AN ISSUE, read from the repository's own history in the workspace: a fix agent ends its turn
   naming the issue (`Fixes #N`), the owner's commit carries it, and once it is pushed the issue is closed by the forge
   (on the default branch) or, from the board, with a comment naming the commit. A commit on the remote branch is
   pushed; one only in the local branch is committed and still to ship. */

// The forges' closing keywords, GitHub's and GitLab's alike: `Fixes #12`, `closes: #12`, `Resolved #12`.
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|implement(?:s|ed)?)\s*:?\s+#(\d+)\b/giu;

/** The issue numbers a commit message says it closes. */
// allow(dependency-text): GitHub's and GitLab's documented closing keywords in a commit this workspace wrote; a wording they do not match reads as no fix found, and the issue stays a plain open one.
export const closedBy = (message: string): number[] => [...message.matchAll(CLOSING)].map((match) => Number(match[1]));

export interface Commit {
    readonly sha: string;
    readonly subject: string;
    readonly message: string;
}

// `git log --format=%H%x1f%s%x1f%B%x1e`: one record a commit, its fields apart.
export const LOG_FORMAT = `--format=%H%x1f%s%x1f%B%x1e`;
export const commitsOf = (log: string): Commit[] =>
    log
        .split(`\x1e`)
        .map((record) => record.replace(/^\n+/u, ``))
        .filter((record) => record !== ``)
        .map((record) => {
            const [sha = ``, subject = ``, message = ``] = record.split(`\x1f`);
            return { sha, subject, message };
        })
        .filter((commit) => /^[0-9a-f]{40}$/u.test(commit.sha));

/** For each open issue a commit says it fixes, the newest such commit: pushed when the remote branch has it. */
export const fixedByOf = (open: ReadonlySet<number>, pushed: readonly Commit[], local: readonly Commit[], commitUrl: (sha: string) => string): Map<number, FixedBy> => {
    const found = new Map<number, FixedBy>();
    const onRemote = new Set(pushed.map((commit) => commit.sha));
    // Newest first, as git logs them: the first commit naming an issue is the one that fixed it last.
    for (const commit of [...local, ...pushed]) {
        for (const number of closedBy(commit.message)) {
            if (!open.has(number) || found.has(number)) {
                continue;
            }
            const isPushed = onRemote.has(commit.sha);
            const fixed: FixedBy = { sha: commit.sha, subject: commit.subject, pushed: isPushed };
            if (isPushed) {
                fixed.url = commitUrl(commit.sha);
            }
            found.set(number, fixed);
        }
    }
    return found;
};

// How far back a round looks: a fix older than this was either closed by the forge long ago or never said so.
const COMMITS_READ = 300;

export type Git = (dir: string, args: readonly string[]) => Promise<string>;

/** The repository's commits on its remote branch and on its local one, newest first; empty where git cannot say. */
export const readCommits = async (git: Git, dir: string): Promise<{ readonly pushed: Commit[]; readonly local: Commit[] }> => {
    const log = async (ref: string): Promise<Commit[]> => {
        try {
            return commitsOf(await git(dir, [`log`, `-n`, String(COMMITS_READ), LOG_FORMAT, ref, `--`]));
        } catch {
            // allow(silent-catch): no upstream, an empty repository or no git at all reads as nothing fixed, never a failed round.
            return [];
        }
    };
    const upstream = await log(`@{upstream}`);
    const pushed = upstream.length > 0 ? upstream : await log(`origin/HEAD`);
    return { pushed, local: await log(`HEAD`) };
};
