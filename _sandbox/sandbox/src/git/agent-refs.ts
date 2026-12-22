import { defaultGit, type GitRunner, politeGit } from "@intentic/base/git";
import { refShaFromFiles } from "../store/git/head-files.js";
import { type RefListing, refsFromFiles } from "../store/git/ref-listing.js";

// Archived agents keep their branch but move it off `refs/heads/` onto a shelf, `refs/agent/<id>`, since git resolves a
// bare name against `refs/<name>` before `refs/heads/<name>`, so `entry.branch` keeps naming the same commit whether
// live or parked.

// Ref namespace strings; the shelf is the branch's own path one level up from `refs/heads/`.
const REFS = "refs/";
const HEADS = `${REFS}heads/`;
const AGENT = "agent/";
const parkedRef = (branch: string): string => `${REFS}${branch}`;
// Where the markers that hold a conversation's commits live (carriedRef, droppedRef below).
const CARRIED = `${REFS}intentic/carried/`;
const DROPPED = `${REFS}intentic/dropped/`;

// Every ref under `prefixes` off the repository's files (store/git/ref-listing.ts), undefined where git must be asked: for a
// runner that is not the daemon's own, and a store this cannot read.
const listedRefs = async (main: string, prefixes: readonly string[], git: GitRunner): Promise<RefListing | undefined> =>
    // allow(silent-catch): files this cannot read are git's to read.
    git === defaultGit || git === politeGit ? refsFromFiles(main, prefixes).catch(() => undefined) : undefined;

// Tip of an agent's branch as the main repo sees it, live or parked; undefined means nothing of this agent's remains.
// Reads both ref spellings in one for-each-ref, since a crash mid-parkAgentRefs can briefly leave both existing.
// The daemon's own runners read the two refs off the files first (head-files.ts), the parked one first as git's sorted
// listing has it: every roster read asked this of every conversation, a spawn each (2026-11-24). An agent branch neither
// file nor packed-refs holds is not there, which a listing of them all can say (a new conversation asks it of every repo);
// any other name the files do not hold is asked of git, which also matches what lies under the name.
export const branchSha = async (main: string, branch: string, git: GitRunner): Promise<string | undefined> => {
    if (git === defaultGit || git === politeGit) {
        // allow(silent-catch): a ref file this cannot read is git's to read.
        const files = async (name: string): Promise<string | undefined> => refShaFromFiles(main, name).catch(() => undefined);
        const read = (await files(parkedRef(branch))) ?? (await files(`${HEADS}${branch}`));
        if (read !== undefined) {
            return read;
        }
        const listed = branch.startsWith(AGENT) ? await listedRefs(main, [`${HEADS}${AGENT}`, parkedRef(AGENT)], git) : undefined;
        if (listed !== undefined) {
            return listed.get(parkedRef(branch)) ?? listed.get(`${HEADS}${branch}`);
        }
    }
    const { stdout } = await git(main, ["for-each-ref", "--format=%(objectname)", `${HEADS}${branch}`, parkedRef(branch)]);
    return stdout.split("\n").find((line) => line !== "");
};

// The agent branch tips of one repo, asked by branch name; the parked spelling wins on a collision.
export interface AgentTips {
    readonly get: (branch: string) => string | undefined;
}

// Read off the ref files (2026-12-22), a dozen small ones a repo, and from git in one spawn where they cannot say. Every
// roster read asks this of every repo, and a reading kept per change netd counted lasted no longer than the next commit
// anywhere in the repo or a minute, so it spawned 18,700 times a day. An unreadable repo has no tips rather than throwing.
export const agentBranchTips = async (main: string, git: GitRunner): Promise<AgentTips> => {
    const listed = await listedRefs(main, [`${HEADS}${AGENT}`, parkedRef(AGENT)], git);
    return listed === undefined
        ? // allow(silent-catch): an unreadable repo has no agent tips to name, as before; the next pass asks again.
          readAgentTips(main, git).catch(() => new Map<string, string>())
        : { get: (branch) => listed.get(parkedRef(branch)) ?? listed.get(`${HEADS}${branch}`) };
};

const readAgentTips = async (main: string, git: GitRunner): Promise<Map<string, string>> => {
    const { stdout } = await git(main, ["for-each-ref", "--format=%(objectname) %(refname)", `${HEADS}${AGENT}`, parkedRef(AGENT)]);
    const tips = new Map<string, string>();
    for (const line of stdout.split("\n")) {
        const [sha, ref] = line.split(" ");
        if (sha === undefined || ref === undefined) {
            continue;
        }
        const branch = ref.startsWith(HEADS) ? ref.slice(HEADS.length) : ref.slice(REFS.length);
        // The listing is sorted, so the parked spelling (`refs/agent/`) comes before the live one.
        if (!tips.has(branch)) {
            tips.set(branch, sha);
        }
    }
    return tips;
};

// Every tip a local branch or a remote-tracking ref names in this repo, each once.
export const branchTips = async (main: string, git: GitRunner): Promise<string[]> => {
    const listed = await listedRefs(main, [HEADS, `${REFS}remotes/`], git);
    const tips =
        listed === undefined
            ? (await git(main, ["for-each-ref", "--format=%(objectname)", HEADS, `${REFS}remotes/`])).stdout.split("\n").filter((line) => line !== "")
            : Array.from(listed.entries(), ([, sha]) => sha);
    return [...new Set(tips)];
};

// Name of the branch the user's checkout is on, for rebasing an agent onto it.
// Undefined on a detached HEAD rather than the literal string "HEAD", which is not a branch to rebase onto.
export const mainBranchOf = async (main: string, git: GitRunner): Promise<string | undefined> => {
    const { stdout } = await git(main, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const branch = stdout.trim();
    return branch === "" || branch === "HEAD" ? undefined : branch;
};

/** Whether an agent's branch stands on `refs/heads/` in this repo now, as opposed to parked or gone. */
export const liveBranchExists = async (main: string, branch: string, git: GitRunner): Promise<boolean> => {
    const listed = branch.startsWith(AGENT) ? await listedRefs(main, [`${HEADS}${AGENT}`], git) : undefined;
    if (listed !== undefined) {
        return listed.get(`${HEADS}${branch}`) !== undefined;
    }
    try {
        await git(main, ["rev-parse", "-q", "--verify", `${HEADS}${branch}`]);
        return true;
    } catch (error) {
        // SAFETY: the git runner rejects with the child's exit status as a numeric `code`; 1 is `--verify`'s "no such ref",
        // and any other failure has said nothing about the branch.
        if ((error as { code?: unknown }).code === 1) {
            return false;
        }
        throw error;
    }
};

// Every agent branch still on `refs/heads/`, with its tip: the conversations that hold a checkout.
const liveHeads = async (main: string, git: GitRunner): Promise<(readonly [string, string])[]> => {
    const listed = await listedRefs(main, [`${HEADS}${AGENT}`], git);
    if (listed !== undefined) {
        return [...listed.entries()];
    }
    const { stdout } = await git(main, ["for-each-ref", "--format=%(objectname) %(refname)", `${HEADS}${AGENT}`]);
    return stdout.split("\n").flatMap((line): (readonly [string, string])[] => {
        const [sha, ref] = line.split(" ");
        return sha === undefined || ref === undefined ? [] : [[ref, sha]];
    });
};

// Parks every branch here belonging to an agent off the board; returns the ids parked. The shelf ref is written before
// the branch is deleted and rolled back on failure, so a crash cannot lose the commit.
export const parkAgentRefs = async (main: string, ids: ReadonlySet<string>, git: GitRunner): Promise<string[]> => {
    const parked: string[] = [];
    for (const [ref, sha] of await liveHeads(main, git)) {
        const branch = ref.slice(HEADS.length);
        if (!ids.has(branch.slice(AGENT.length))) {
            continue;
        }
        await git(main, ["update-ref", parkedRef(branch), sha]);
        try {
            // Fails if a worktree still has this branch checked out; git is the authority here, not this module.
            await git(main, ["branch", "-D", branch]);
            parked.push(branch.slice(AGENT.length));
        } catch {
            await git(main, ["update-ref", "-d", parkedRef(branch)]).catch(() => undefined);
        }
    }
    return parked;
};

// The shelf ref a conversation's branch is parked on, by its id.
export const parkedRefOf = (id: string): string => parkedRef(`${AGENT}${id}`);

// Every parked branch in this repo, by the conversation id it belongs to, with its tip; read by the retention that
// lets old ones go (parked-ref-retention.ts). `ids` narrows the read to those conversations.
export const parkedAgentRefs = async (main: string, git: GitRunner, ids?: readonly string[]): Promise<Map<string, string>> => {
    const patterns = ids === undefined ? [parkedRef(AGENT)] : ids.map(parkedRefOf);
    if (patterns.length === 0) {
        return new Map();
    }
    const { stdout } = await git(main, ["for-each-ref", "--format=%(objectname) %(refname)", ...patterns]);
    const parked = new Map<string, string>();
    for (const line of stdout.split("\n")) {
        const [sha, ref] = line.split(" ");
        if (sha !== undefined && ref !== undefined && ref.startsWith(parkedRef(AGENT))) {
            parked.set(ref.slice(parkedRef(AGENT).length), sha);
        }
    }
    return parked;
};

// Moves a parked branch back onto `refs/heads/`, a no-op for one that never left; required before `git worktree add`,
// which would otherwise check the commit out detached.
export const unparkAgentRef = async (main: string, branch: string, git: GitRunner): Promise<void> => {
    const listed = await listedRefs(main, [parkedRef(AGENT)], git);
    const sha =
        listed === undefined
            ? (await git(main, ["for-each-ref", "--format=%(objectname)", parkedRef(branch)])).stdout.trim()
            : (listed.get(parkedRef(branch)) ?? "");
    if (sha === "") {
        return;
    }
    await git(main, ["update-ref", `${HEADS}${branch}`, sha]);
    await git(main, ["update-ref", "-d", parkedRef(branch)]);
};

// Where the last carry of a conversation's work off a branch of its own left that copy's HEAD
// (conversations/worktrees/stray-work.ts); outside `refs/heads/`, so no branch listing shows it.
export const carriedRef = (branch: string): string => `${CARRIED}${branch.startsWith(AGENT) ? branch.slice(AGENT.length) : branch}`;

// Where a conversation's branch stood before the last catch-up that let commits of it go as landed (land/sync.ts): the
// work as it was, kept whatever the rebase did, until the branch itself is dropped. Outside `refs/heads/` as the carry
// marker is.
export const droppedRef = (branch: string): string => `${DROPPED}${branch.startsWith(AGENT) ? branch.slice(AGENT.length) : branch}`;

// Drops an agent's commits from this repo for good, used by discard and archive purge.
// Deletes both spellings since the caller does not know which one holds it, and the markers that hold its commits too.
// Only the ones the ref files hold are asked of git: an archived conversation has its parked ref and nothing else, and a
// purge of thousands spent three processes per repository on refs that were never there.
export const dropAgentRef = async (main: string, branch: string, git: GitRunner): Promise<void> => {
    const listed = await listedRefs(main, [`${HEADS}${AGENT}`, parkedRef(AGENT), CARRIED, DROPPED], git);
    const held = (ref: string): boolean => listed === undefined || listed.get(ref) !== undefined;
    if (held(`${HEADS}${branch}`)) {
        // allow(silent-catch): a branch that is not there, or that a checkout still stands on, is git's to refuse.
        await git(main, ["branch", "-D", branch]).catch(() => undefined);
    }
    for (const ref of [parkedRef(branch), carriedRef(branch), droppedRef(branch)]) {
        if (held(ref)) {
            // allow(silent-catch): where the files could not say, most of these were never there to delete.
            await git(main, ["update-ref", "-d", ref]).catch(() => undefined);
        }
    }
};

// Whether `ancestor` is reachable from `descendant`, via `git merge-base --is-ancestor`'s exit code; shared by both
// land-side readers so they cannot disagree about what "reachable" means.
export const isAncestor = async (dir: string, ancestor: string, descendant: string, git: GitRunner): Promise<boolean> => {
    // Every commit is its own ancestor; asking git costs a process to hear it.
    if (ancestor === descendant) {
        return true;
    }
    try {
        await git(dir, ["merge-base", "--is-ancestor", ancestor, descendant]);
        return true;
    } catch {
        return false;
    }
};
