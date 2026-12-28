import { mapPool, serialLock } from "@intentic/base/async";
import { exitCodeOf } from "@intentic/base/errors";
import { type RunnerSync, runnerGitUrl, runnerIncomingRef } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { ROOT_REPO } from "../workspace/layout/repo-discovery.js";
import { commitLeftovers, sendRescuesHome, settleLine } from "./mirror/conversation-line.js";
import {
    deliveredRef,
    git,
    isAncestor,
    PARENT_MAIN_REF,
    PARENT_TURN_REF,
    revParse,
    type RunnerSyncDeps,
    type SyncRepo,
    type SyncSay,
} from "./mirror/mirror-git.js";
import { adoptMirrored, ensureGitDir, mirrorOf, moveMirror, retireForeignRepos } from "./mirror/mirror-tree.js";
import type { RunnerIdentity } from "./runner-identity.js";

export { gitEnv, type RunnerSyncDeps, type SyncSay } from "./mirror/mirror-git.js";

/* THE RUNNER'S SIDE OF A SYNC, over the parent's own git door: fetched before a turn, pushed to refs/runner-incoming/<id>
   after. The main lines and repositories are the parent's, copied (mirror/mirror-tree.ts); the conversation's own branch
   and checkout may hold work the parent never received (mirror/conversation-line.ts).

   A pull fetches every repo before it moves any, then moves the root repo before the others. Until 2026-12-25 each repo did all
   of its own, a few at once: one whose fetch failed left the others moved, and a nested repository was filled while the
   repo around it still had files in its folder. */

// One sync at a time on this runner. Every pull moves the same parking refs and checks out the same main line in the
// shared working dir, so two conversations dispatched here together (a fan-out) would otherwise race on the repo's
// index.lock and on each other's parked refs, failing one turn before it starts.
const exclusively = serialLock();

// How many of a sync's repos are worked at once. They share nothing but the link: one at a time, an eleven-repo
// workspace spent ~45 s on every push and pull (ginger-v2nz, 2026-11-24), most of it on repos the turn never touched.
const REPO_CONCURRENCY = 4;

// Runs `work` over the repos, a few at once, each to its end: one repo's failure never hides another's delivery, and the
// first failure is the sync's once all are done.
const eachRepo = async (repos: readonly SyncRepo[], work: (repo: SyncRepo) => Promise<void>): Promise<void> => {
    const failures: unknown[] = [];
    await mapPool(repos, REPO_CONCURRENCY, async (repo) => {
        try {
            await work(repo);
        } catch (error) {
            failures.push(error);
        }
    });
    if (failures.length > 0) {
        throw failures[0];
    }
};

// The root repo before the others: every one of them sits in a folder of its, which is the root repo's until that has
// moved (workspace/layout/repo-discovery.ts finds no repository inside another).
const rootFirst = async (repos: readonly SyncRepo[], work: (repo: SyncRepo) => Promise<void>): Promise<void> => {
    await eachRepo(
        repos.filter(({ repo }) => repo === ROOT_REPO),
        work,
    );
    await eachRepo(
        repos.filter(({ repo }) => repo !== ROOT_REPO),
        work,
    );
};

// Whether a conversation's checkout holds nothing its parent lacks: no change git would carry (untracked files included,
// which a push commits as leftovers), and its tip inside what the parent last had of the branch, or inside the parent's
// main line. Asked of this runner's own git alone, before its idle reclaim retires the checkout (reclaim/runner-reclaim.ts);
// anything it cannot answer reads as not yet handed back.
export const workHandedBack = async (checkout: string, conversationId: string): Promise<boolean> => {
    const reaches = async (ref: string): Promise<boolean> =>
        isAncestor(undefined, checkout, await revParse(undefined, checkout, "HEAD"), await revParse(undefined, checkout, ref));
    try {
        return (
            (await git(undefined, checkout, ["status", "--porcelain"])) === "" &&
            ((await reaches(deliveredRef(conversationId))) || (await reaches(PARENT_MAIN_REF)))
        );
    } catch {
        // a checkout git cannot read is kept, which is what false says
        return false;
    }
};

export const syncFromParent = (deps: RunnerSyncDeps, identity: RunnerIdentity, input: RunnerSync, say: SyncSay): Promise<void> =>
    exclusively(() => pullFromParent(deps, identity, input, say));

// `leftovers` false pushes the branch's tip alone: the turn is still running there, so its checkout is mid-write.
export const pushToParent = (
    deps: RunnerSyncDeps,
    identity: RunnerIdentity,
    input: RunnerSync,
    say: SyncSay,
    options: { readonly leftovers?: boolean } = {},
): Promise<void> => exclusively(() => eachRepo(input.repos, (repo) => deliverRepo(deps, identity, input, repo, say, options.leftovers ?? true)));

const pullFromParent = async (deps: RunnerSyncDeps, identity: RunnerIdentity, input: RunnerSync, say: SyncSay): Promise<void> => {
    const sent = new Set<string>();
    await eachRepo(input.repos, async (repo) => {
        if (await fetchRepo(deps, identity, input, repo, say)) {
            sent.add(repo.repo);
        }
    });
    await retireForeignRepos(identity, deps, wholeList(input), say);
    // Under each repo's lock, which every other git of this daemon's in the shared working dir holds: a checkout cut from
    // it, a panel's write.
    await rootFirst(input.repos, (repo) =>
        deps.worktrees.withRepoLock(repo.repo, () => moveMirror(identity, mirrorOf(deps, repo), repo.mainBranch, say)),
    );
    await rootFirst(input.repos, async ({ repo, dir }) => {
        const mirror = mirrorOf(deps, { repo, dir });
        if (sent.has(repo)) {
            await settleLine(deps, identity, { repo, dir: mirror.dir, branch: input.branch, conversationId: input.conversationId }, say);
        }
        await sendRescuesHome(identity, mirror.gitDir, runnerGitUrl(identity.parentUrl, repo), repo, input.conversationId, say);
        say(`${repo}: up to date`);
    });
};

// The parent's whole list of repositories, unless it leaves out one this very sync carries: a list read while the parent's
// own workspace was changing is no word on what to remove here.
const wholeList = ({ workspaceRepos, repos }: RunnerSync): readonly string[] | undefined =>
    workspaceRepos !== undefined && repos.every(({ repo }) => workspaceRepos.includes(repo)) ? workspaceRepos : undefined;

// Whether this copy's parking ref already reads the commit the parent said its ref is at: then a fetch would bring
// nothing, and costs a round trip and a git process on each side (two per repo, every turn; 2026-12-15 audit).
const alreadyAt = async (identity: RunnerIdentity, cwd: string, ref: string, tip: string | undefined): Promise<boolean> =>
    tip !== undefined && (await revParse(identity, cwd, ref)) === tip;

// Whether `ref` names no branch the parent has: `ls-remote --exit-code` exits 2 for that and nothing else. A name git
// would not take answers the same way without being an absent branch, so it is asked of git first.
const parentLacks = async (identity: RunnerIdentity, cwd: string, url: string, ref: string): Promise<boolean> => {
    try {
        await git(identity, cwd, ["check-ref-format", ref]);
    } catch {
        // a malformed name is not an absent branch; the fetch's own refusal is what fails the sync.
        return false;
    }
    try {
        await git(identity, cwd, ["ls-remote", "--exit-code", url, ref]);
        return false;
    } catch (error) {
        return exitCodeOf(error) === 2;
    }
};

// Parks the parent's main line and the conversation's branch in the repo's git dir, moving nothing; false when the parent
// has no such branch yet, which this repo then starts from its main line. Any other failure fails the sync, since the
// parent hard-resets onto what comes back and main lacks the earlier turns.
const fetchRepo = async (
    deps: RunnerSyncDeps,
    identity: RunnerIdentity,
    { branch }: RunnerSync,
    { repo, dir, mainBranch, mainTip, branchTip }: SyncRepo,
    say: SyncSay,
): Promise<boolean> => {
    const mirror = mirrorOf(deps, { repo, dir });
    await ensureGitDir(identity, deps, mirror);
    await adoptMirrored(identity, mirror);
    const { gitDir } = mirror;
    const url = runnerGitUrl(identity.parentUrl, repo);
    if (!(await alreadyAt(identity, gitDir, PARENT_MAIN_REF, mainTip))) {
        say(`${repo}: fetching from the parent…`);
        await git(identity, gitDir, ["fetch", "--no-tags", url, `+refs/heads/${mainBranch}:${PARENT_MAIN_REF}`]);
    }
    if (await alreadyAt(identity, gitDir, PARENT_TURN_REF, branchTip)) {
        return true;
    }
    try {
        await git(identity, gitDir, ["fetch", "--no-tags", url, `+refs/heads/${branch}:${PARENT_TURN_REF}`]);
        return true;
    } catch (error) {
        if (await parentLacks(identity, gitDir, url, `refs/heads/${branch}`)) {
            say(`${repo}: the parent has no ${branch} yet, starting it at ${mainBranch}`);
            return false;
        }
        throw error;
    }
};

const deliverRepo = async (
    deps: RunnerSyncDeps,
    identity: RunnerIdentity,
    input: RunnerSync,
    { repo, dir }: SyncRepo,
    say: SyncSay,
    leftovers: boolean,
): Promise<void> => {
    const { gitDir } = mirrorOf(deps, { repo, dir });
    const url = runnerGitUrl(identity.parentUrl, repo);
    // Leftovers that cannot be committed fail the delivery, but only once the commits beside them have gone.
    let stranded: { readonly error: unknown } | undefined;
    if (leftovers) {
        await commitLeftovers(deps, repo, input.conversationId, say).catch((error: unknown) => {
            stranded = { error };
        });
    }
    await deliverBranchOf(identity, input, repo, gitDir, url, say);
    if (stranded !== undefined) {
        throw stranded.error;
    }
};

// The conversation's branch as it stands, and any snapshot set aside for it.
const deliverBranchOf = async (identity: RunnerIdentity, input: RunnerSync, repo: string, gitDir: string, url: string, say: SyncSay): Promise<void> => {
    const tip = await revParse(identity, gitDir, `refs/heads/${input.branch}`);
    if (tip === "") {
        // A repo the turn never touched has no branch here; nothing to deliver is a normal answer.
        say(`${repo}: no ${input.branch} here, nothing to push`);
        return;
    }
    // The tip the parent already has (the branch it sent, or this tip's earlier push) costs no round trip: on an
    // eleven-repo workspace that was ten pushes of unchanged branches per delivery, twice per turn.
    if (tip !== (await revParse(identity, gitDir, deliveredRef(input.conversationId)))) {
        say(`${repo}: pushing ${tip.slice(0, 7)}…`);
        await git(identity, gitDir, ["push", "--no-verify", url, `+refs/heads/${input.branch}:${runnerIncomingRef(input.conversationId)}`]);
        await git(identity, gitDir, ["update-ref", deliveredRef(input.conversationId), tip]);
    }
    await sendRescuesHome(identity, gitDir, url, repo, input.conversationId, say);
};
