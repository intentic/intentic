import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { LandedUpdate } from "@intentic/sandbox-contract/schemas/agent-undo";
import type { Services } from "../../../composition.js";
import { headSha } from "../../../git/changes/changes.js";
import { CONVERSATION_TRAILER, conversationTrailer } from "../../../git-identity.js";
import { opt } from "../../../opt.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { sharedTitleOf } from "../../seal/seal-family.js";
import { mainTreeRepos } from "../branch/branch-repos.js";
import { claimedPaths } from "../origins.js";
import { landsInMainTree } from "./undoable.js";

// WHAT OF A CONVERSATION'S LANDED WORK CAN BE TAKEN BACK OUT (2026-12-31), read off git and never off the record, which
// keeps the last land's tips alone: what it put in the main tree that nothing has committed yet (origins.ts, the claim a
// version commit would take), then every commit on the main line that names it (the Conversation-Id trailer both the
// version commit and a person's own Commit write), newest first. One land is one update however many repositories it
// reached: each takes a commit of its own under the one message.

const RS = "\x1e";
const US = "\x1f";
const FORMAT = `${RS}%H${US}%P${US}%ct${US}%s${US}%B${US}`;
const REVERTS = /^This reverts commit ([0-9a-f]{40,64})/gmu;

/** One commit of the main line an undo reverses. */
export interface LandedCommit {
    readonly repo: string;
    readonly sha: string;
    readonly subject: string;
    readonly paths: readonly string[];
}

/** One repo's share of the work nothing has committed: the paths, and the land that put them there. */
export interface OpenWork {
    readonly repo: string;
    // The land's tip, and the main-line commit it was written over.
    readonly tip: string;
    readonly head: string;
    readonly paths: readonly string[];
}

/** An update as it is undone: the contract's row, with what of git it is. */
export interface UndoableUpdate {
    readonly shown: LandedUpdate;
    readonly open: readonly OpenWork[];
    readonly commits: readonly LandedCommit[];
}

type ReadDeps = Pick<Services, "agents" | "agentWorktrees" | "agentOrigins">;

interface ReadCommit extends LandedCommit {
    readonly at: number;
    readonly message: string;
    // Every conversation its trailers name.
    readonly conversations: readonly string[];
    readonly merges: boolean;
}

const TRAILER = `${CONVERSATION_TRAILER}: `;

const parse = (repo: string, record: string): ReadCommit | undefined => {
    const [sha = "", parents = "", at = "0", subject = "", message = "", files = ""] = record.split(US);
    if (sha === "") {
        return undefined;
    }
    return {
        repo,
        sha,
        subject,
        message: message.trim(),
        at: Number(at) * 1000,
        paths: files.split("\0").map((path) => path.replace(/^\n+/u, "")).filter((path) => path !== ""),
        conversations: message.split("\n").flatMap((line) => (line.startsWith(TRAILER) ? [line.slice(TRAILER.length).trim()] : [])),
        // Reversing a merge needs a side to keep, and one with no parent has nothing before it: neither is a land's.
        merges: parents.split(" ").filter((parent) => parent !== "").length !== 1,
    };
};

// The commits that have been taken back: named by a "This reverts commit" that has not itself been taken back.
const revertedIn = (commits: readonly ReadCommit[]): ((sha: string) => boolean) => {
    const by = new Map<string, string[]>();
    for (const commit of commits) {
        for (const [, sha = ""] of commit.message.matchAll(REVERTS)) {
            by.set(sha, [...(by.get(sha) ?? []), commit.sha]);
        }
    }
    const reverted = (sha: string): boolean => (by.get(sha) ?? []).some((revert) => !reverted(revert));
    return reverted;
};

// One repo's commits that name the conversation and still stand, newest first. Nothing of it is older than it is.
const standingCommits = async (repo: string, dir: string, id: string, since: number, git: GitRunner): Promise<ReadCommit[]> => {
    const { stdout } = await git(dir, [
        "log", "--fixed-strings", `--grep=${conversationTrailer(id)}`, "--grep=This reverts commit ", `--since=${new Date(since).toISOString()}`,
        "--name-only", "--no-renames", "-z", `--format=${FORMAT}`, "HEAD", "--",
    ]);
    const commits = stdout.split(RS).flatMap((record) => parse(repo, record) ?? []);
    const reverted = revertedIn(commits);
    return commits.filter((commit) => commit.conversations.includes(id) && !commit.merges && !reverted(commit.sha));
};

// The commits of one land put together: each repository's under the one message, no two from the same repository, in the order
// the repositories came in rather than by which was a second later.
const grouped = (commits: readonly ReadCommit[]): ReadCommit[][] => {
    const updates: ReadCommit[][] = [];
    for (const commit of commits.toSorted((a, b) => b.at - a.at)) {
        const last = updates.at(-1);
        if (last !== undefined && last[0]?.message === commit.message && !last.some(({ repo }) => repo === commit.repo)) {
            last.push(commit);
        } else {
            updates.push([commit]);
        }
    }
    const repos = [...new Set(commits.map(({ repo }) => repo))];
    return updates.map((update) => update.toSorted((a, b) => repos.indexOf(a.repo) - repos.indexOf(b.repo)));
};

const committedUpdate = (deps: Pick<Services, "agents">, id: string, commits: readonly [ReadCommit, ...ReadCommit[]]): UndoableUpdate => {
    const others = [...new Set(commits.flatMap(({ conversations }) => conversations))].filter((other) => other !== id);
    return {
        shown: {
            key: commits.map(({ repo, sha }) => `${repo}@${sha}`).join(" "),
            title: commits[0].subject,
            at: commits[0].at,
            files: commits.reduce((count, { paths }) => count + paths.length, 0),
            repos: commits.map(({ repo }) => repo),
            committed: true,
            ...opt(
                "with",
                others.length === 0
                    ? undefined
                    : others.map((other) => {
                          const entry = deps.agents.entry(other);
                          return { id: other, ...opt("title", entry === undefined ? undefined : sharedTitleOf(entry)) };
                      }),
            ),
        },
        open: [],
        commits: commits.map(({ repo, sha, subject, paths }) => ({ repo, sha, subject, paths })),
    };
};

const openWorkIn = async (deps: ReadDeps, entry: IsolatedAgent, git: GitRunner): Promise<OpenWork[]> => {
    const found = await Promise.all(
        mainTreeRepos(entry.placement).map(async ({ repo, landedTip, landedHead }) => {
            if (landedTip === undefined || landedHead === undefined) {
                return [];
            }
            const dir = deps.agentWorktrees.mainDir(repo);
            const claimed = claimedPaths(await deps.agentOrigins.forRepo(repo, dir), entry.id);
            // What the claim keeps of a file somebody has put back already is nothing to undo.
            const differing = claimed.length === 0 ? new Set<string>() : await unlikeHead(dir, git);
            const paths = claimed.filter((path) => differing.has(path));
            return paths.length === 0 ? [] : [{ repo, tip: landedTip, head: landedHead, paths }];
        }),
    );
    return found.flat();
};

const listed = (stdout: string): string[] => stdout.split("\0").filter((path) => path !== "");

// Every path the tree holds otherwise than its HEAD, untracked ones included.
const unlikeHead = async (dir: string, git: GitRunner): Promise<ReadonlySet<string>> => {
    const [changed, added] = await Promise.all([
        git(dir, ["--no-optional-locks", "diff", "--name-only", "--no-renames", "-z", "HEAD"]),
        git(dir, ["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
    return new Set([...listed(changed.stdout), ...listed(added.stdout)]);
};

const openUpdate = (entry: IsolatedAgent, open: readonly OpenWork[]): UndoableUpdate => ({
    shown: {
        key: open.map(({ repo, tip, head }) => `${repo}@${head}..${tip}`).join(" "),
        title: entry.landing.message?.subject ?? sharedTitleOf(entry) ?? entry.id,
        at: Math.max(...entry.placement.repos.map(({ landedAt }) => landedAt ?? 0)),
        files: open.reduce((count, { paths }) => count + paths.length, 0),
        repos: open.map(({ repo }) => repo),
        committed: false,
    },
    open,
    commits: [],
});

/** Everything it landed that is still in the main tree, newest first. The caller holds the repos' locks where it writes on it. */
export const undoableUpdates = async (deps: ReadDeps, entry: IsolatedAgent, git: GitRunner = defaultGit): Promise<UndoableUpdate[]> => {
    if (!landsInMainTree(entry)) {
        return [];
    }
    const open = await openWorkIn(deps, entry, git);
    const commits = await Promise.all(
        mainTreeRepos(entry.placement).map(async ({ repo }) => {
            const dir = deps.agentWorktrees.mainDir(repo);
            // a repository gone, or with no commit yet, has nothing of it to list.
            return (await headSha(dir, git).catch(() => undefined)) === undefined ? [] : standingCommits(repo, dir, entry.id, entry.createdAt, git);
        }),
    );
    return [
        ...(open.length === 0 ? [] : [openUpdate(entry, open)]),
        ...grouped(commits.flat()).flatMap(([first, ...rest]) => (first === undefined ? [] : [committedUpdate(deps, entry.id, [first, ...rest])])),
    ];
};
