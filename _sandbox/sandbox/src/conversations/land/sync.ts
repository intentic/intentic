import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { headSha } from "../../git/changes/changes.js";
import { rebaseOnto, rebaseSince } from "../../git/changes/changes-commits.js";
import { AGENT_GIT_AUTHOR, withConversationTrailer } from "../../git-identity.js";
import { uncommittedPaths } from "../../git/changes/checkout-status.js";
import { droppedRef } from "../../git/agent-refs.js";
import { commitsBetween, isAncestor, mergeBaseOf } from "../../git/feed/ancestry.js";
import { readBySha } from "../../git/feed/by-sha.js";
import { identity } from "../../git/git.js";
import { mainLineSha } from "../../git/main-line-tip.js";
import { mainLineUnder, presenceOf } from "./agent-changes.js";
import { commitWorktreeRemainder } from "../../git/remote/root-repo.js";
import type { Upstream } from "./land-target.js";
import type { AgentWorktrees } from "../worktrees/worktrees.js";
import { assertLinked } from "../worktrees/checkout-link.js";
import type { BranchLines } from "./branch/branch-land.js";
import { clearOfTurn } from "./clear-of-turn.js";
import { ignoredUnderFolders, isIgnoreFile, settleWorktreeUnhidden } from "./unhidden/unhidden.js";

// Rebase only this worktree onto main (or the parent's checkpointed checkout) before turns/land, without a repo lock.
// Retry via replaySinceLanded only after upstreamAccountsForPrefix proves upstream still contains the dropped commits' content.
// Pin the pre-drop tip at refs/intentic/dropped/<id>. A recorded land alone never proves its content survived.
// Skip standsElsewhere branches; stray-work.ts carries their commits to agent/<id> without rewriting the user's chosen branch.

// A repo whose branch was not on main's tip; `commits` are the main-line commits between the two, gained if rebased,
// still missing if `blocked`.
export interface RepoSync {
    readonly repo: string;
    // Main-line sha the branch now sits on, or failed to reach.
    readonly onto: string;
    readonly commits: number;
    // Paths those commits touched.
    readonly moved: readonly string[];
    // Moved paths this agent also edited, committed or not; the actionable subset to recheck.
    readonly overlap: readonly string[];
    // The rebase did not apply and was rolled back; the branch is still on its old base.
    readonly blocked?: true;
    // Not tried: what the main line moved is not clear of this branch's own changes (`overlap`, clear-of-turn.ts).
    readonly held?: true;
}

// How far a sync may go. `always` rebases whatever moved, as every sync before a turn, after a card and before a land.
// `clear` is the mid-turn catch-up's (agent/run/main-catch-up.ts): main-line repos only, and only where what the main
// line moved merges clean with what this branch changed, open edits included, in files the turn is not working on now
// (clear-of-turn.ts). It runs between two tool calls, so what the agent had not committed is left uncommitted (`reopenRemainder`).
export type SyncGate = "always" | "clear";

// Whether a sync moved the branch: neither refused by git nor held back by the gate.
export const syncMoved = (repo: RepoSync): boolean => repo.blocked !== true && repo.held !== true;

// Paths a span touched, `--no-renames`: `moved` and `mine` below are intersected by path, and a collapsed rename would
// never match on its source side.
const pathsOf = async (dir: string, args: readonly string[], git: GitRunner): Promise<string[]> => {
    const { stdout } = await git(dir, ["diff", "--name-only", "--no-renames", "-z", ...args]);
    return stdout.split("\0").filter((path) => path !== "");
};

// The commit a composed checkout stands on, off its files where they say it (changes.ts headSha). One with no commit of
// its own to move is a checkout something went wrong in, so it stops this repo's sync as git's own refusal did.
const standingAt = async (dir: string, git: GitRunner): Promise<string> => {
    const head = await headSha(dir, git);
    if (head === undefined) {
        throw new Error(`${dir} stands on no commit to sync`);
    }
    return head;
};

// The same between two commits, asked in the main repo: every conversation that catches up over the same stretch of the
// main line has the one answer.
const pathsBetween = (main: string, from: string, to: string, git: GitRunner): Promise<string[]> =>
    readBySha("paths", main, [from, to], git, () => pathsOf(main, [from, to], git));

// Whether the tree the work lands in can still account for every path the prefix about to be dropped carries. `landedTip`
// is bookkeeping, not evidence: a land copies content into that tree and records the rung, and the user can then discard
// all of it in the Changes panel without a single sha moving. A path is accounted for when the tree still reads the same
// on it (the land is committed, or landed and not yet committed), or when the upstream's own history has moved it since
// the fork and the path is still there, which is the user editing what they landed. A path the upstream moved AWAY (a
// rename, a deletion) is not that: the land never reached it, and its commit is the only copy of the work. One path
// unaccounted for means the land is not there any more: the rung is void and the prefix must not be dropped.
const upstreamAccountsForPrefix = async (
    worktree: string,
    // The checkout the work lands in: the main tree's, or the parent's for a child following it.
    upstream: string,
    onto: string,
    landedTip: string,
    // Upstream movement since divergence, already read for the report.
    moved: readonly string[],
    git: GitRunner,
): Promise<boolean> => {
    try {
        // Three-dot: the prefix's own side of the fork, so main-line movement is not mistaken for landed work.
        const prefix = await pathsOf(worktree, [`${onto}...${landedTip}`], git);
        if (prefix.length === 0) {
            return true;
        }
        // Through a runner of its own, so git is asked and no kept reading is (git/feed): this decides what is dropped.
        const { inWorkspace } = await presenceOf(upstream, worktree, landedTip, prefix, (dir, args, options) => git(dir, args, options));
        const edited = new Set(moved);
        for (const path of prefix) {
            if (!inWorkspace.has(path) && !(edited.has(path) && (await pathExists(join(upstream, path))))) {
                return false;
            }
        }
        return true;
    } catch {
        // A probe that could not run has proven nothing; refusing costs a conflict errand, dropping costs the work.
        return false;
    }
};

// The one road by which a catch-up lets commits go: everything up to `landedTip` dropped and only what follows replayed,
// taken only while HEAD still descends from `landedTip` and the upstream still accounts for what it drops. The tip as it
// stood is pinned first. `undefined` when the drop is not proven safe and nothing was tried; else whether it replayed.
const replaySinceLanded = async (
    worktree: string,
    upstream: string,
    onto: string,
    landedTip: string | undefined,
    moved: readonly string[],
    id: string,
    git: GitRunner,
): Promise<boolean | undefined> => {
    if (landedTip === undefined || !(await isAncestor(worktree, landedTip, "HEAD", git))) {
        return undefined;
    }
    if (!(await upstreamAccountsForPrefix(worktree, upstream, onto, landedTip, moved, git))) {
        return undefined;
    }
    const tip = await standingAt(worktree, git);
    await git(worktree, ["update-ref", droppedRef(id), tip]);
    return (await rebaseSince(worktree, onto, landedTip, AGENT_GIT_AUTHOR, git)).ok;
};

// What a sync's rewrite put on show that the checkout's ignore files hid before it, moved or hidden (unhidden.ts), so the
// next checkpoint does not commit it. After a rebase that already went through, so a failure only leaves it on show.
const settleAfterSync = async (repo: string, worktree: string, rows: readonly string[], beforeTip: string, git: GitRunner): Promise<void> => {
    if (rows.length === 0) {
        return;
    }
    try {
        await settleWorktreeUnhidden(repo, worktree, rows, beforeTip, await standingAt(worktree, git), git);
        // the rebase stands either way; a file left on show is what every sync did before this.
    } catch {}
};

// The commit a mid-turn sync made of the agent's open edits, taken back once the rebase carried it: the branch as the
// agent left it, on the main line's new tip. Left as a commit, the agent's next `git status` read empty (about fifteen
// conversations on 2026-12-21 and 22 stopped to look for their work), and a check given the files it lists had none to
// check. Only a tip that still is that commit is taken back, by the date and message a rebase keeps. Paths come back
// unstaged. On a failure the commit stands, as every other sync leaves it.
const reopenRemainder = async (worktree: string, remainder: string, git: GitRunner): Promise<void> => {
    const identityOf = async (rev: string): Promise<string> => (await git(worktree, ["log", "-1", "--format=%at%x00%B", rev])).stdout;
    try {
        const [made, carried] = await Promise.all([identityOf(remainder), identityOf("HEAD")]);
        if (made === carried) {
            await git(worktree, ["reset", "--mixed", "-q", "HEAD~1"]);
        }
        // the rebase stands and the edits are safe in the commit; a land takes them from there.
    } catch {}
};

// How far a branch at `tip` is behind `head`, read before a rebase moves `tip`, and which of that it edited itself. `since`
// is the commit its own work starts at: where the two parted, or `base` where main was rewritten (syncOne); undefined for
// unrelated histories, which git then refuses to compare.
const readBehind = async (
    { repo, worktree, main }: { readonly repo: string; readonly worktree: string; readonly main: string },
    tip: string,
    head: string,
    since: string | undefined,
    git: GitRunner,
): Promise<{ readonly behind: RepoSync; readonly touched: readonly string[] }> => {
    // Side by side: a land waits on them, and none needs another's answer.
    const [moved, own, dirty, gained] = await Promise.all([
        since === undefined ? pathsOf(worktree, [`${tip}...${head}`], git) : pathsBetween(main, since, head, git),
        // A branch that stands where the two parted has nothing of its own to name.
        since === undefined || since === tip ? [] : pathsBetween(main, since, tip, git),
        // What the agent has written and not yet committed is its own work too: mid-turn the likeliest to be open, and at a
        // Stop the files a refused rebase will stop on (agent/run/main-catch-up.ts).
        uncommittedPaths(worktree, git),
        commitsBetween(main, tip, head, git),
    ]);
    const mine = new Set([...own, ...dirty]);
    return { behind: { repo, onto: head, commits: gained.length, moved, overlap: moved.filter((path) => mine.has(path)) }, touched: [...moved, ...mine] };
};

// A branch with no commit of its own moved up to `head` in place, its open edits left open: nothing has to be replayed, so
// nothing has to be committed first either. Git refuses it whole, with nothing touched, where an open edit or an untracked
// file is in the way, and the rebase below then says what of it clashes.
const fastForwarded = async (worktree: string, head: string, git: GitRunner): Promise<boolean> => {
    try {
        await git(worktree, [...identity(AGENT_GIT_AUTHOR), "merge", "--ff-only", "--no-autostash", "--quiet", head]);
        return true;
        // as said above.
    } catch {
        return false;
    }
};

// The branch moved onto `head`: forward where it has nothing of its own (`forward`), else by `replay`, its dirty remainder
// committed first, since `git rebase` refuses to start on a dirty tree. What the old ignore files hid is settled after.
// `beforeTip` is the tip the move started from, which a refusal rolled the branch back onto.
const replayed = async (
    worktrees: AgentWorktrees,
    { id, repo, title }: { readonly id: string; readonly repo: string; readonly title: string | undefined },
    { touched, forward }: { readonly touched: readonly string[]; readonly forward: string | undefined },
    replay: () => Promise<boolean>,
    git: GitRunner,
): Promise<{ readonly ok: boolean; readonly committed: boolean; readonly beforeTip: string }> => {
    const worktree = worktrees.worktreeDir(id, repo);
    const moved = async (move: () => Promise<boolean>): Promise<{ readonly ok: boolean; readonly beforeTip: string }> => {
        const beforeTip = await standingAt(worktree, git);
        // an unread listing only skips the settling after the rebase, which then changes nothing.
        const beforeIgnored = await ignoredUnderFolders(worktree, touched.filter(isIgnoreFile), git).catch((): readonly string[] => []);
        const ok = await move();
        if (ok) {
            await settleAfterSync(repo, worktree, beforeIgnored, beforeTip, git);
            // The branch may now record its submodules elsewhere; left behind, a hand-made commit would take that back.
            await worktrees.settleSubmodules(id, repo);
        }
        return { ok, beforeTip };
    };
    if (forward !== undefined) {
        const went = await moved(() => fastForwarded(worktree, forward, git));
        if (went.ok) {
            return { ...went, committed: false };
        }
    }
    const committed = await commitWorktreeRemainder(repo, worktree, withConversationTrailer(`Agent: ${title ?? id}`, id), worktrees.mainDir("root"), git);
    return { ...(await moved(replay)), committed };
};

const syncOne = async (
    worktrees: AgentWorktrees,
    id: string,
    repo: string,
    // Main-line commit the branch was cut from or last synced onto.
    base: string | undefined,
    // Sha where this repo's work last reached main, from the registry's land bookkeeping.
    landedTip: string | undefined,
    title: string | undefined,
    git: GitRunner,
    gate: SyncGate,
): Promise<RepoSync | undefined> => {
    const worktree = worktrees.worktreeDir(id, repo);
    // An archived, not yet re-attached checkout has no worktree; skipping is safe, the next attached turn syncs it.
    if (!(await pathExists(join(worktree, ".git")))) {
        return undefined;
    }
    if (!(await worktrees.attached(id, repo))) {
        return undefined; // Standing on a branch of its own: see `standsElsewhere`.
    }
    // The main line's tip, not HEAD: a checkout moved off it anyway is not what this branch follows (main-line-tip.ts).
    const head = await mainLineSha(worktrees.mainDir(repo), git);
    if (head === undefined) {
        return undefined; // Unborn HEAD, or the main checkout is gone: no main line to sit on.
    }
    const tip = await standingAt(worktree, git);
    if (tip === head) {
        return undefined;
    }
    // Where the two parted, which also says whether the branch holds the main line's tip already.
    const main = worktrees.mainDir(repo);
    const merged = await mergeBaseOf(main, head, tip, git);
    // Main rewritten behind `base` (mainLineUnder): the commits between the merge-base and `base` are ones main dropped,
    // not this branch's work, so only what follows `base` is replayed and counted as the branch's own. A plain rebase
    // would carry every dropped commit back into the branch, and from there into the owner's tree at the next land.
    // Landed work a person undid reads the same way (undo/undo.ts).
    const floor = base === undefined || merged === undefined ? merged : await mainLineUnder(worktree, merged, base, tip, git);
    // On top of the main line already, with nothing under its own work that the main line dropped; under a running turn
    // that much is left for the next sync that is not.
    if (merged === head && (floor === merged || gate === "clear")) {
        return undefined;
    }
    const since = floor === merged ? undefined : floor;
    const { behind, touched } = await readBehind({ repo, worktree, main }, tip, head, floor, git);
    if (gate === "clear" && !(await clearOfTurn(worktree, { anchor: since ?? merged ?? "", head, tip, overlap: behind.overlap }, git))) {
        return { ...behind, held: true };
    }
    const replay = async (): Promise<boolean> => {
        const rebased = since === undefined ? await rebaseOnto(worktree, head, AGENT_GIT_AUTHOR, git) : await rebaseSince(worktree, head, since, AGENT_GIT_AUTHOR, git);
        return rebased.ok || (await replaySinceLanded(worktree, main, head, landedTip, behind.moved, id, git)) === true;
    };
    const { ok, committed, beforeTip } = await replayed(worktrees, { id, repo, title }, { touched, forward: merged === tip ? head : undefined }, replay, git);
    // Refused or not: a refusal rolled the branch back onto that same commit.
    if (gate === "clear" && committed) {
        await reopenRemainder(worktree, beforeTip, git);
    }
    return ok ? behind : { ...behind, blocked: true };
};

// A repo onto another checkout's HEAD rather than the main line: its parent's, for a child cut from it, or a branch's,
// for a repo started from that branch (branch-land.ts). Only this branch's own commits are replayed: from its last land's
// tip where the upstream is read to still hold what that drops (`replaySinceLanded`), else from the upstream commit it
// sat on (`base`), every commit of it. A refusal rolls back and leaves the branch where it was, as the main line's does.
const syncOntoCheckout = async (
    worktrees: AgentWorktrees,
    id: string,
    upstream: string,
    composed: SyncedRepo,
    title: string | undefined,
    git: GitRunner,
): Promise<RepoSync | undefined> => {
    const { repo, base, landedTip } = composed;
    const worktree = worktrees.worktreeDir(id, repo);
    if (base === undefined || !(await pathExists(join(worktree, ".git"))) || !(await pathExists(join(upstream, ".git")))) {
        return undefined;
    }
    if (!(await worktrees.attached(id, repo))) {
        return undefined; // Standing on a branch of its own: see `standsElsewhere`.
    }
    const head = await headSha(upstream, git);
    if (head === undefined) {
        return undefined;
    }
    const tip = await standingAt(worktree, git);
    const main = worktrees.mainDir(repo);
    const merged = tip === head ? head : await mergeBaseOf(main, head, tip, git);
    if (merged === head) {
        return undefined;
    }
    const { behind, touched } = await readBehind({ repo, worktree, main }, tip, head, merged, git);
    const replay = async (): Promise<boolean> =>
        (await replaySinceLanded(worktree, upstream, head, landedTip, behind.moved, id, git)) ?? (await rebaseSince(worktree, head, base, AGENT_GIT_AUTHOR, git)).ok;
    const { ok } = await replayed(worktrees, { id, repo, title }, { touched, forward: merged === tip ? head : undefined }, replay, git);
    return ok ? behind : { ...behind, blocked: true };
};

// A child's repo onto its parent's checkout, the parent's remainder committed first, so the child sits on everything the
// parent has written.
const syncOntoParent = async (
    worktrees: AgentWorktrees,
    id: string,
    parent: string,
    composed: SyncedRepo,
    title: string | undefined,
    git: GitRunner,
): Promise<RepoSync | undefined> => {
    const upstream = worktrees.worktreeDir(parent, composed.repo);
    if (composed.base === undefined || !(await pathExists(join(upstream, ".git"))) || !(await worktrees.attached(id, composed.repo))) {
        return undefined;
    }
    // The remainder is the parent's own work on the parent's branch, so the trailer names the parent, not the child.
    const remainder = withConversationTrailer(`Agent: before ${title ?? id} caught up`, parent);
    await commitWorktreeRemainder(composed.repo, upstream, remainder, worktrees.mainDir("root"), git);
    return syncOntoCheckout(worktrees, id, upstream, composed, title, git);
};

// One repo of a composition as a sync reads it: the land rung (`landedTip`) the main line's retry needs, the commit
// a child cut from its parent sits on (`base`), and for a repo started from a branch the checkout of that branch it
// follows instead of either (`line`, branch-land.ts).
interface SyncedRepo {
    readonly repo: string;
    readonly base?: string | undefined;
    readonly landedTip?: string | undefined;
    readonly line?: string | undefined;
}

const MAIN_LINE: Upstream = { kind: "main" };

/**
 * The repos as a sync should read them: `base` moved to where the branch now parts from the checkout it follows, for one
 * that rebased itself onto that checkout by hand, which no sync recorded. Every other repo comes back as it was given.
 * Whoever syncs records the moved ones, whatever the sync itself comes to. On 2026-12-25 a child told to catch up rebased
 * onto its parent's commit while its base stayed 790 files behind: each sync replayed the parent's own commits and
 * clashed, and its land was refused over files it never touched.
 */
export const rebasedByHand = <Repo extends SyncedRepo>(
    worktrees: AgentWorktrees,
    id: string,
    repos: readonly Repo[],
    upstream: Upstream,
    git: GitRunner = defaultGit,
): Promise<readonly Repo[]> =>
    Promise.all(
        repos.map(async (composed): Promise<Repo> => {
            const { repo, base } = composed;
            const followed = composed.line ?? (upstream.kind === "parent" ? worktrees.worktreeDir(upstream.parent, repo) : undefined);
            const worktree = worktrees.worktreeDir(id, repo);
            if (base === undefined || followed === undefined || !(await pathExists(join(followed, ".git"))) || !(await pathExists(join(worktree, ".git")))) {
                return composed;
            }
            if (!(await worktrees.attached(id, repo))) {
                return composed; // Standing on a branch of its own: see `standsElsewhere`.
            }
            const [head, tip] = await Promise.all([headSha(followed, git), headSha(worktree, git)]);
            if (head === undefined || tip === undefined) {
                return composed;
            }
            const merged = head === tip ? head : await mergeBaseOf(worktrees.mainDir(repo), head, tip, git);
            const floor = merged === undefined ? base : await mainLineUnder(worktree, merged, base, tip, git);
            return floor === base ? composed : { ...composed, base: floor };
        }),
    );

// Syncs every repo of a conversation's composition; returns only repos that were behind, empty when all already sit on
// their upstream's tip. Runs concurrently across repos: separate git dirs and branches, no shared state.
export const syncConversation = async (
    worktrees: AgentWorktrees,
    id: string,
    repos: readonly SyncedRepo[],
    title: string | undefined,
    upstream: Upstream = MAIN_LINE,
    git: GitRunner = defaultGit,
    gate: SyncGate = "always",
): Promise<RepoSync[]> => {
    // `clear` follows the main line alone: a parent's checkout or a branch's moves with work in flight, not lands.
    if (upstream.kind === "none" || (gate === "clear" && upstream.kind !== "main")) {
        return [];
    }
    // A checkout that stopped sharing main's objects would make every range below a raw `bad object`.
    await assertLinked(worktrees, id, repos);
    const results = await Promise.all(
        repos.map((composed) => {
            if (composed.line !== undefined) {
                return gate === "clear" ? undefined : syncOntoCheckout(worktrees, id, composed.line, composed, title, git);
            }
            return upstream.kind === "parent"
                ? syncOntoParent(worktrees, id, upstream.parent, composed, title, git)
                : syncOne(worktrees, id, composed.repo, composed.base, composed.landedTip, title, git, gate);
        }),
    );
    return results.filter((result) => result !== undefined);
};

// Re-runs the sync immediately before land, since main can move again mid-turn. Returns the composition with `base`
// moved to each rebased repo's new sha (its own rebase by hand included), via the injected `recordWorktree`.
// Structural shape this module needs off a composition row, so it takes no dependency on the registry's store types.
type ComposedRepo = { readonly repo: string; readonly base: string; readonly landedTip?: string | undefined };

export const syncBeforeLand = async <Repo extends ComposedRepo>(
    worktrees: AgentWorktrees,
    // `lines`: the checkouts of the branches repos follow instead (branch-land.ts branchLinesOf).
    entry: { readonly id: string; readonly title?: string | undefined; readonly repos: readonly Repo[]; readonly lines?: BranchLines },
    recordWorktree: (id: string, repos: readonly Repo[]) => Promise<void>,
    upstream: Upstream = MAIN_LINE,
    git: GitRunner = defaultGit,
): Promise<readonly Repo[]> => {
    const recorded = entry.repos.map(({ repo, base, landedTip }) => ({ repo, base, landedTip, line: entry.lines?.get(repo)?.dir }));
    const standing = await rebasedByHand(worktrees, entry.id, recorded, upstream, git);
    const synced = await syncConversation(worktrees, entry.id, standing, entry.title, upstream, git);
    const onto = new Map([...standing.map(({ repo, base }) => [repo, base] as const), ...synced.filter(syncMoved).map((repo) => [repo.repo, repo.onto] as const)]);
    if (entry.repos.every(({ repo, base }) => onto.get(repo) === base)) {
        return entry.repos;
    }
    // a fresh record per repo is the point: these are the registry's own persisted rows
    const moved = entry.repos.map((composed): Repo => ({ ...composed, base: onto.get(composed.repo) ?? composed.base }));
    await recordWorktree(entry.id, moved);
    return moved;
};
