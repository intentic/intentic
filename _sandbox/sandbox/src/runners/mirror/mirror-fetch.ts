import { keyedLock } from "@intentic/base/async";
import { exitCodeOf } from "@intentic/base/errors";
import { sizeLabel } from "@intentic/base/format";
import { runnerGitUrl } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { RunnerIdentity } from "../runner-identity.js";
import { bringFilesOf, lacksBigFiles, WITHOUT_BIG_FILES } from "./first-download.js";
import { git, isAncestor, mergeBase, PARENT_MAIN_REF, PARENT_TURN_REF, type RunnerSyncDeps, type SyncRepo, type SyncSay } from "./mirror-git.js";
import { type Standing, standingIn, type StandingOf } from "./mirror-standing.js";
import { adoptMirrored, ensureGitDir, type Mirror, mirrorOf } from "./mirror-tree.js";
import { noteDownload, spanLabel } from "./sync-progress.js";

/* WHAT THE PARENT HAS, BROUGHT INTO A REPO'S GIT DIR. Nothing of the working dir or of any branch moves here, so it runs
   beside turns and beside other conversations' pulls; only two fetches of one repo wait for each other, and the second
   then mostly finds what it came for. */

// By git dir. A pull that arrives while the background brings a repo (main-line-follower.ts) waits for that download
// instead of starting its own.
const fetching = keyedLock<string>();

/** A repo as a fetch left it. `turn` is the commit the conversation's branch is at in the parent, empty while it has none. */
export interface Fetched {
    readonly mirror: Mirror;
    readonly mainBranch: string;
    readonly standing: Standing;
    readonly turn: string;
    // Whether anything had to be fetched for it.
    readonly asked: boolean;
}

type Brought = Pick<Fetched, "standing" | "turn">;
type Turn = NonNullable<StandingOf["turn"]>;

interface Asked {
    readonly identity: RunnerIdentity;
    readonly mirror: Mirror;
    readonly url: string;
    readonly repo: SyncRepo;
    readonly turn: Turn | undefined;
    readonly say: SyncSay;
}

// Whether the commit the parent's branch is at is here with everything under it: a ref names it, or the main line holds
// it. Never that git has an object of that name, which an unpack cut short leaves behind without its files.
const holds = async ({ identity, mirror }: Asked, tip: string, standing: Standing): Promise<boolean> =>
    [standing.parentMain, standing.parentTurn, standing.branch, standing.delivered].includes(tip) ||
    (await isAncestor(identity, mirror.gitDir, tip, standing.parentMain));

// Both lines as the parent said they are as it asked, found without asking it anything; undefined when something is to be
// fetched. A main line is never taken for "behind what is here": a parent that undid a commit went back on purpose.
const alreadyHere = async (asked: Asked, standing: Standing): Promise<string | undefined> => {
    const { mainTip, branchTip } = asked.repo;
    if (mainTip === undefined || standing.parentMain !== mainTip) {
        return undefined;
    }
    if (asked.turn === undefined) {
        return "";
    }
    return branchTip !== undefined && (await holds(asked, branchTip, standing)) ? branchTip : undefined;
};

// Whether `ref` names no branch the parent has: `ls-remote --exit-code` exits 2 for that and nothing else. A name git
// would not take answers the same way without being an absent branch, so it is asked of git first.
const parentLacks = async ({ identity, mirror, url }: Asked, ref: string): Promise<boolean> => {
    try {
        await git(identity, mirror.gitDir, ["check-ref-format", ref]);
    } catch {
        // a malformed name is not an absent branch; the fetch's own refusal is what fails the sync.
        return false;
    }
    try {
        await git(identity, mirror.gitDir, ["ls-remote", "--exit-code", url, ref]);
        return false;
    } catch (error) {
        return exitCodeOf(error) === 2;
    }
};

const mainLine = ({ repo }: Asked): string => `+refs/heads/${repo.mainBranch}:${PARENT_MAIN_REF}`;
const turnLine = (turn: Turn): string => `+refs/heads/${turn.branch}:${PARENT_TURN_REF}`;

const fetchLines = async (asked: Asked, lines: readonly string[], heard: (chunk: string) => void, whole: boolean): Promise<void> => {
    const { identity, mirror, url } = asked;
    await git(identity, mirror.gitDir, ["fetch", "--progress", "--no-tags", whole ? "--no-filter" : WITHOUT_BIG_FILES, url, ...lines], { onStderr: heard });
};

// The turn's branch, beside `others` in one fetch, or without it where the parent has no such branch yet, which this repo
// then starts from its main line. Any other failure fails the sync, since the parent hard-resets onto what comes back and
// main lacks the earlier turns.
const fetchTurn = async (asked: Asked, turn: Turn, others: readonly string[], fetch: (lines: readonly string[]) => Promise<void>): Promise<boolean> => {
    try {
        await fetch([...others, turnLine(turn)]);
        return true;
    } catch (error) {
        if (!(await parentLacks(asked, `refs/heads/${turn.branch}`))) {
            throw error;
        }
        asked.say(`${asked.repo.repo}: the parent has no ${turn.branch} yet, starting it at ${asked.repo.mainBranch}`);
        if (others.length > 0) {
            await fetch(others);
        }
        return false;
    }
};

// What moved, in as few fetches as the parent's own word allows: both lines in one, and none for a branch the main line
// about to come holds. A parent that did not say where a line is has it fetched on its own, as it may have none.
const bringLines = async (asked: Asked, before: Standing, fetch: (lines: readonly string[]) => Promise<void>, look: () => Promise<Standing>): Promise<Brought> => {
    const { repo, turn } = asked;
    const main = repo.mainTip !== undefined && before.parentMain === repo.mainTip ? [] : [mainLine(asked)];
    const { branchTip } = repo;
    if (turn !== undefined && branchTip !== undefined && branchTip !== repo.mainTip && !(await holds(asked, branchTip, before))) {
        const came = await fetchTurn(asked, turn, main, fetch);
        const standing = await look();
        return { standing, turn: came ? standing.parentTurn : "" };
    }
    if (main.length > 0) {
        await fetch(main);
    }
    const standing = await look();
    if (turn === undefined) {
        return { standing, turn: "" };
    }
    if (branchTip !== undefined && (await holds(asked, branchTip, standing))) {
        return { standing, turn: branchTip };
    }
    return (await fetchTurn(asked, turn, [], fetch)) ? { standing, turn: (await look()).parentTurn } : { standing, turn: "" };
};

const bringIn = async (deps: RunnerSyncDeps, asked: Asked): Promise<Brought & Pick<Fetched, "asked">> => {
    const { identity, mirror, url, repo, turn, say } = asked;
    const { gitDir } = mirror;
    await ensureGitDir(identity, deps, mirror);
    const look = (): Promise<Standing> => standingIn(identity, gitDir, { mainBranch: repo.mainBranch, turn });
    const before = await look();
    const here = await alreadyHere(asked, before);
    const partial = await lacksBigFiles(gitDir);
    if (here !== undefined && !partial) {
        return { standing: before, turn: here, asked: false };
    }
    await adoptMirrored(identity, mirror, before);
    const first = before.parentMain === "" && before.main === "";
    const download = noteDownload(gitDir, repo.repo);
    const from = Date.now();
    try {
        if (here === undefined) {
            say(first ? `${repo.repo}: downloading it for the first time, big old files after` : `${repo.repo}: fetching from the parent…`);
        }
        const brought =
            here === undefined
                ? await bringLines(asked, before, (lines) => fetchLines(asked, lines, download.heard, !first), look)
                : { standing: await look(), turn: here };
        if (first || partial) {
            // Asked on every fetch until the rest is in: a download cut between the two would leave a line without its files.
            const { parentMain } = brought.standing;
            const tips = [parentMain, brought.turn].filter((tip) => tip !== "");
            const base = brought.turn === "" ? "" : await mergeBase(identity, gitDir, parentMain, brought.turn);
            await bringFilesOf(identity, gitDir, url, [...new Set(base === "" ? tips : [...tips, base])], { onStderr: download.heard });
        }
        return { ...brought, asked: here === undefined };
    } finally {
        const ms = Date.now() - from;
        const bytes = download.over();
        deps.perf?.record("runner.fetch", ms, { repo: repo.repo, first, bytes });
        if (bytes > 0) {
            say(`${repo.repo}: ${sizeLabel(bytes)} in ${spanLabel(ms)}`);
        }
    }
};

/**
 * Parks the parent's main line and the conversation's branch in the repo's git dir, asking the parent only for what is not
 * here. Without `turn`, the main line alone.
 */
export const fetchRepo = async (deps: RunnerSyncDeps, identity: RunnerIdentity, repo: SyncRepo, turn: Turn | undefined, say: SyncSay): Promise<Fetched> => {
    const mirror = mirrorOf(deps, repo);
    const { gitDir } = mirror;
    const asked: Asked = { identity, mirror, url: runnerGitUrl(identity.parentUrl, repo.repo), repo, turn, say };
    // Most repos of most pulls: read outside the lock, since a fetch moves its refs last. Not of a repo whose first
    // download is not all in, whose files come after its refs.
    if (!(await lacksBigFiles(gitDir))) {
        // no git dir yet, or none git can read, is for the path below to make or to report.
        const standing = await standingIn(identity, gitDir, { mainBranch: repo.mainBranch, turn }).catch(() => undefined);
        const here = standing === undefined ? undefined : await alreadyHere(asked, standing);
        if (standing !== undefined && here !== undefined) {
            return { mirror, mainBranch: repo.mainBranch, standing, turn: here, asked: false };
        }
    }
    return { mirror, mainBranch: repo.mainBranch, ...(await fetching(gitDir, () => bringIn(deps, asked))) };
};
