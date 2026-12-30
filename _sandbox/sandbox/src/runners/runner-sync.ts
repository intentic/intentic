import { keyedLock, mapPool, serialLock } from "@intentic/base/async";
import { type RunnerSync, runnerGitUrl, runnerIncomingRef } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { ROOT_REPO } from "../workspace/layout/repo-discovery.js";
import { commitLeftovers, sendRescuesHome, settleLine } from "./mirror/conversation-line.js";
import { type Fetched, fetchRepo } from "./mirror/mirror-fetch.js";
import { deliveredRef, git, isAncestor, PARENT_MAIN_REF, revParse, type RunnerSyncDeps, type SyncRepo, type SyncSay } from "./mirror/mirror-git.js";
import { standingIn } from "./mirror/mirror-standing.js";
import { bringOpenEdits, bringSubmodules, sendOpenEdits, sendSubmodules } from "./mirror/mirror-submodules.js";
import { foreignRepos, type Mirror, mirrorOf, moveMirror, retireRepo, standsOnParentMain } from "./mirror/mirror-tree.js";
import { paced, spanLabel, type SyncNow, watchDownloads } from "./mirror/sync-progress.js";
import type { RunnerIdentity } from "./runner-identity.js";

export { gitEnv, type RunnerSyncDeps, type SyncSay } from "./mirror/mirror-git.js";

/* THE RUNNER'S SIDE OF A SYNC, over the parent's own git door: fetched before a turn, pushed to refs/runner-incoming/<id>
   after. The main lines and repositories are the parent's, copied (mirror/mirror-tree.ts); the conversation's own branch
   and checkout may hold work the parent never received (mirror/conversation-line.ts).

   A pull fetches every repo before it moves any, then moves the root repo before the others. Until 2026-12-25 each repo did all
   of its own, a few at once: one whose fetch failed left the others moved, and a nested repository was filled while the
   repo around it still had files in its folder.

   And it does only what the parent's word and the mirror's own refs say is left to do (2026-12-28). Every pull used to
   check, fetch, move and write every repo, one conversation at a time for the whole runner: two seconds for a turn
   nothing had moved for, and behind a first download, all of that download. Now a repo that stands where the parent's
   does is read once and left; what waits, waits only for what it shares: a repo's fetch for another fetch of that repo
   (mirror/mirror-fetch.ts), a move for another move (`moving`), and a conversation's sync for that conversation's own. */

// The mirror's working dirs moved by one pull at a time: they nest, and each is one index.
const moving = serialLock();

// A conversation's own branch and checkout, by its id: its pull and its push take turns.
const ofConversation = keyedLock<string>();

// How many of a sync's repos are worked at once. They share nothing but the link: one at a time, an eleven-repo
// workspace spent ~45 s on every push and pull (ginger-v2nz, 2026-11-24), most of it on repos the turn never touched.
const REPO_CONCURRENCY = 4;

// How many are only settled at once: a ref or two each, whose cost is the disk's flush and not this machine's work.
const SETTLED_AT_ONCE = 16;

// Runs `work` over the repos, a few at once, each to its end: one repo's failure never hides another's delivery, and the
// first failure is the sync's once all are done.
const eachRepo = async <Repo>(repos: readonly Repo[], work: (repo: Repo) => Promise<void>, atOnce = REPO_CONCURRENCY): Promise<void> => {
    const failures: unknown[] = [];
    await mapPool(repos, atOnce, async (repo) => {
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
const rootFirst = async <Repo extends { readonly mirror: Mirror }>(repos: readonly Repo[], work: (repo: Repo) => Promise<void>, atOnce?: number): Promise<void> => {
    const isRoot = ({ mirror }: Repo): boolean => mirror.repo === ROOT_REPO;
    await eachRepo(repos.filter(isRoot), work, atOnce);
    await eachRepo(
        repos.filter((repo) => !isRoot(repo)),
        work,
        atOnce,
    );
};

// Whether a conversation's checkout holds nothing its parent lacks: no change git would carry (untracked files included,
// which a push commits as leftovers, and whatever status.showUntrackedFiles says of them), and its tip inside what the parent last had of the branch, or inside the parent's
// main line. Asked of this runner's own git alone, before its idle reclaim retires the checkout (reclaim/runner-reclaim.ts);
// anything it cannot answer reads as not yet handed back.
export const workHandedBack = async (checkout: string, conversationId: string): Promise<boolean> => {
    const reaches = async (ref: string): Promise<boolean> =>
        isAncestor(undefined, checkout, await revParse(undefined, checkout, "HEAD"), await revParse(undefined, checkout, ref));
    try {
        return (
            (await git(undefined, checkout, ["status", "--porcelain", "--untracked-files=normal"])) === "" &&
            ((await reaches(deliveredRef(conversationId))) || (await reaches(PARENT_MAIN_REF)))
        );
    } catch {
        // a checkout git cannot read is kept, which is what false says
        return false;
    }
};

export const syncFromParent = (
    deps: RunnerSyncDeps,
    identity: RunnerIdentity,
    input: RunnerSync,
    say: SyncSay,
    now: SyncNow = () => undefined,
): Promise<void> => ofConversation(input.conversationId, () => pullFromParent(deps, identity, input, say, now));

// `leftovers` false pushes the branch's tip alone: the turn is still running there, so its checkout is mid-write.
export const pushToParent = (
    deps: RunnerSyncDeps,
    identity: RunnerIdentity,
    input: RunnerSync,
    say: SyncSay,
    options: { readonly leftovers?: boolean } = {},
): Promise<void> =>
    ofConversation(input.conversationId, () => eachRepo(input.repos, (repo) => deliverRepo(deps, identity, input, repo, say, options.leftovers ?? true)));

// How long a sync's stages took, by name.
type Stages = Partial<Record<"fetch" | "wait" | "move" | "settle", number>>;

const timed = async <T>(stages: Stages, stage: keyof Stages, task: () => Promise<T>): Promise<T> => {
    const from = Date.now();
    try {
        return await task();
    } finally {
        stages[stage] = Date.now() - from;
    }
};

const pullFromParent = async (deps: RunnerSyncDeps, identity: RunnerIdentity, input: RunnerSync, say: SyncSay, now: SyncNow): Promise<void> => {
    const from = Date.now();
    const stages: Stages = {};
    const counts = { fetched: 0, moved: 0 };
    let failed = true;
    try {
        const { fetched, foreign } = await timed(stages, "fetch", () => bringOver(deps, identity, input, say, now));
        counts.fetched = fetched.filter(({ asked }) => asked).length;
        counts.moved = await moveAll(deps, identity, { fetched, foreign }, { say, now, stages });
        await timed(stages, "settle", () => settleAll(deps, identity, input, fetched, say));
        failed = false;
    } finally {
        const ms = Date.now() - from;
        const fields = { conversation: input.conversationId, repos: input.repos.length, ...counts };
        deps.perf?.record("runner.pull", ms, { ...fields, ...stages }, failed);
        for (const [stage, took] of Object.entries(stages)) {
            deps.perf?.record(`runner.pull.${stage}`, took, fields, failed);
        }
        const spent = Object.entries(stages).map(([stage, took]) => `${stage} ${spanLabel(took)}`);
        say(
            `${failed ? "not finished" : "up to date"} after ${spanLabel(ms)} (${spent.join(", ")}): ` +
                `${counts.fetched} of ${input.repos.length} repositories fetched, ${counts.moved} moved`,
        );
    }
};

interface BroughtOver {
    readonly fetched: readonly Fetched[];
    readonly foreign: readonly string[];
}

// Every repo's lines from the parent, and beside it which repositories here are no longer the parent's.
const bringOver = async (deps: RunnerSyncDeps, identity: RunnerIdentity, input: RunnerSync, say: SyncSay, now: SyncNow): Promise<BroughtOver> => {
    const fetched: Fetched[] = [];
    const unwatch = watchDownloads(
        input.repos.map((repo) => mirrorOf(deps, repo).gitDir),
        now,
    );
    try {
        const [foreign] = await Promise.all([
            foreignRepos(deps, wholeList(input)),
            eachRepo(input.repos, async (repo) => {
                const brought = await fetchRepo(deps, identity, repo, input, say);
                fetched.push(brought);
                const of = { identity, repo, mirror: brought.mirror, say };
                await bringSubmodules(of, [brought.standing.parentMain, brought.turn]);
                await bringOpenEdits(of, input.conversationId);
            }),
        ]);
        return { fetched, foreign };
    } finally {
        unwatch();
    }
};

// How long a move may wait for another's before the wait is worth a word.
const WAIT_SAID_AFTER_MS = 1_000;

// Moves the working dirs that are not where the parent's main line is, and takes out the repositories it has no more; how
// many moved. Most turns move none, and then wait for nobody.
const moveAll = async (
    deps: RunnerSyncDeps,
    identity: RunnerIdentity,
    { fetched, foreign }: BroughtOver,
    { say, now, stages }: { readonly say: SyncSay; readonly now: SyncNow; readonly stages: Stages },
): Promise<number> => {
    const left = await Promise.all(fetched.map(async (repo) => ((await standsOnParentMain(repo.mirror, repo.standing)) ? [] : [repo])));
    const due = left.flat();
    if (due.length === 0 && foreign.length === 0) {
        return 0;
    }
    let moved = 0;
    const from = Date.now();
    const doing = paced(now);
    const word = setTimeout(() => doing("waiting for another conversation's files to be written"), WAIT_SAID_AFTER_MS);
    await moving(() => {
        clearTimeout(word);
        stages.wait = Date.now() - from;
        // Under each repo's lock, which every other git of this daemon's in the shared working dir holds: a checkout cut
        // from it, a panel's write.
        return timed(stages, "move", async () => {
            for (const repo of foreign) {
                await deps.worktrees.withRepoLock(repo, () => retireRepo(identity, mirrorOf(deps, { repo, dir: repo }), say));
            }
            await rootFirst(due, async ({ mirror, mainBranch }) => {
                moved += (await deps.worktrees.withRepoLock(mirror.repo, () => moveMirror(identity, mirror, mainBranch, say, doing))) ? 1 : 0;
            });
        });
    });
    doing("");
    return moved;
};

// The conversation's own line in every repo the parent has it in, and home with whatever an older build set aside.
const settleAll = (deps: RunnerSyncDeps, identity: RunnerIdentity, input: RunnerSync, fetched: readonly Fetched[], say: SyncSay): Promise<void> =>
    rootFirst(
        fetched,
        async ({ mirror: { repo, gitDir }, standing, turn }) => {
            const { conversationId, branch } = input;
            if (turn !== "") {
                await settleLine(deps, identity, { repo, gitDir, branch, conversationId, tip: standing.branch, delivered: standing.delivered, parentTip: turn }, say);
            }
            if (standing.rescues) {
                await sendRescuesHome(identity, gitDir, runnerGitUrl(identity.parentUrl, repo), repo, conversationId, say);
            }
        },
        SETTLED_AT_ONCE,
    );

// The parent's whole list of repositories, unless it leaves out one this very sync carries: a list read while the parent's
// own workspace was changing is no word on what to remove here.
const wholeList = ({ workspaceRepos, repos }: RunnerSync): readonly string[] | undefined =>
    workspaceRepos !== undefined && repos.every(({ repo }) => workspaceRepos.includes(repo)) ? workspaceRepos : undefined;

const deliverRepo = async (
    deps: RunnerSyncDeps,
    identity: RunnerIdentity,
    input: RunnerSync,
    of: SyncRepo,
    say: SyncSay,
    leftovers: boolean,
): Promise<void> => {
    const { repo } = of;
    const mirror = mirrorOf(deps, of);
    const { gitDir } = mirror;
    const url = runnerGitUrl(identity.parentUrl, repo);
    // Leftovers that cannot be committed fail the delivery, but only once the commits beside them have gone. So do a
    // submodule's commits that cannot be sent.
    let stranded: { readonly error: unknown } | undefined;
    const strands = (error: unknown): void => {
        stranded ??= { error };
    };
    if (leftovers) {
        await commitLeftovers(deps, repo, input.conversationId, say).catch(strands);
    }
    const from = { identity, repo: of, mirror, say };
    await sendSubmodules(from, input.conversationId).catch(strands);
    if (leftovers) {
        await sendOpenEdits(from, input.conversationId, deps.worktrees.worktreeDir(input.conversationId, repo)).catch(strands);
    }
    await deliverBranchOf(identity, input, of, gitDir, url, say);
    if (stranded !== undefined) {
        throw stranded.error;
    }
};

// The conversation's branch as it stands, and any snapshot set aside for it.
const deliverBranchOf = async (identity: RunnerIdentity, input: RunnerSync, { repo, mainBranch }: SyncRepo, gitDir: string, url: string, say: SyncSay): Promise<void> => {
    const { branch: tip, delivered, rescues } = await standingIn(identity, gitDir, { mainBranch, turn: input });
    if (tip === "") {
        // A repo the turn never touched has no branch here; nothing to deliver is a normal answer.
        say(`${repo}: no ${input.branch} here, nothing to push`);
        return;
    }
    // The tip the parent already has (the branch it sent, or this tip's earlier push) costs no round trip: on an
    // eleven-repo workspace that was ten pushes of unchanged branches per delivery, twice per turn.
    if (tip !== delivered) {
        say(`${repo}: pushing ${tip.slice(0, 7)}…`);
        await git(identity, gitDir, ["push", "--no-verify", url, `+refs/heads/${input.branch}:${runnerIncomingRef(input.conversationId)}`]);
        await git(identity, gitDir, ["update-ref", deliveredRef(input.conversationId), tip]);
    }
    if (rescues) {
        await sendRescuesHome(identity, gitDir, url, repo, input.conversationId, say);
    }
};
