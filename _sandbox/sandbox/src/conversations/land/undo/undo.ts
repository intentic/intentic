import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { AgentUndoResult } from "@intentic/sandbox-contract/schemas/agent-undo";
import type { LandResult } from "@intentic/sandbox-contract/schemas/agents";
import type { Services } from "../../../composition.js";
import { branchSha, droppedRef, undoneRef } from "../../../git/agent-refs.js";
import { headSha } from "../../../git/changes/changes.js";
import { runOrAbort } from "../../../git/changes/changes-commits.js";
import { isAncestor } from "../../../git/feed/ancestry.js";
import { identity } from "../../../git/git.js";
import { AGENT_GIT_AUTHOR, type CommitSigner, withConversationTrailer } from "../../../git-identity.js";
import { waitForRunBuilds } from "../../../hosts/runs/run-builds.js";
import { opt } from "../../../opt.js";
import { type IsolatedAgent, isIsolated, type RepoRecord, type Undone } from "../../registry/agents-store.js";
import { sharedTitleOf } from "../../seal/seal-family.js";
import { mainTreeRepos } from "../branch/branch-repos.js";
import { assertOnMainLine } from "../landable.js";
import { landSubmodules } from "../patch/land-submodules.js";
import { rederiveSettled, rederiveWrites, scheduleRederive } from "../rederive.js";
import { withReposLocked } from "../run/repo-locks.js";
import { pushLanded } from "../settle/push-landed.js";
import { syncBeforeLand } from "../sync.js";
import { settleLandingInBackground, versionCommitsSettled, versionRuleOf } from "../version-landed.js";
import { type UndoableUpdate, undoableUpdates } from "./landed-updates.js";
import { landedOver, reverse, type Reversal, type ReversalOutcome, type Reversed } from "./reversal.js";

// LANDED WORK UNDONE WITH A PRESS (2026-12-31). Somebody lands a conversation's work to see it running, does not like it,
// and until now had to ask its agent to take it out again, or find each commit in History. This takes it out of the main
// tree with no turn: what nothing has committed out of the files, each commit by one that reverses it (reversal.ts), the
// newest updates first and as many as were asked for.
//
// THE BRANCH LETS GO OF IT TOO. A branch that kept work its owner had just thrown out would carry it into the next land:
// a rebase replays it onto a main line that no longer has it. So its record says the main line dropped it, which is what a
// sync already understands (sync.ts, `base` past the merge-base), and the branch is synced there and then: the next turn
// starts on the workspace as its owner sees it, with whatever the branch held past its last land still on top. The turn
// is told so (undone-note.ts), since its own history still ends on having landed it.
//
// THE WAY BACK is the press a card already offers for landed work that is gone, Land again: with nothing on the branch to
// land, it reverses the undo by what the record kept of it (`redoUndone`).

export type UndoDeps = Services;

/** The list the reader chose from is no longer what stands: something landed, or was undone, since. */
export class UndoMovedError extends Error {
    constructor() {
        super("its landed work has changed since this was opened: look again before undoing it");
        this.name = "UndoMovedError";
    }
}

export interface UndoPress {
    readonly by: Undone["by"];
    // Who signs the commits that reverse the work: whoever pressed, as the owner's policy names them.
    readonly signer: CommitSigner;
}

type RepoUndone = Undone["repos"][number];

const titled = (entry: IsolatedAgent): string => sharedTitleOf(entry) ?? entry.id;

const mainRepos = (entry: IsolatedAgent): string[] => mainTreeRepos(entry.placement).map(({ repo }) => repo);

// The conversation's main trees at rest: version commits under way made, a run's build let finish, the derived files of the
// last land written, and a point in History to go back to. Answers its record as that left it.
const atRest = async (services: UndoDeps, id: string, label: (title: string) => string): Promise<IsolatedAgent | undefined> => {
    const held = isolated(services, id);
    if (held === undefined) {
        return undefined;
    }
    const repos = mainRepos(held);
    await versionCommitsSettled(services, repos);
    await waitForRunBuilds(services, id, repos);
    await rederiveSettled(repos.map((repo) => services.agentWorktrees.mainDir(repo)));
    // a restore point is a second way back, never what holds up the first.
    await services.history.snapshot("user", label(titled(held))).catch((error: unknown) => services.logger.warn({ err: error, id }, "undo: no restore point could be taken"));
    return isolated(services, id);
};

const isolated = (services: Pick<Services, "agents">, id: string): IsolatedAgent | undefined => {
    const entry = services.agents.entry(id);
    return entry !== undefined && isIsolated(entry) ? entry : undefined;
};

const onMainTrees = <T>(services: UndoDeps, entry: IsolatedAgent, task: () => Promise<T>): Promise<T> =>
    withReposLocked(services.agentWorktrees, mainRepos(entry), (repo) => services.agentWorktrees.mainDir(repo), task);

type WrittenSpan = Reversed["wrote"][number] & { readonly repo: string; readonly main: string };

const spansOf = (services: UndoDeps, reversed: readonly Reversed[]): WrittenSpan[] =>
    reversed.flatMap(({ repo, wrote }) => wrote.map(({ from, tip }) => ({ repo, main: services.agentWorktrees.mainDir(repo), from, tip })));

// A submodule stands where its checkout does, which moving the branch leaves alone. Root's are repositories of their own.
const moveSubmodules = async (services: UndoDeps, id: string, spans: readonly WrittenSpan[], git: GitRunner): Promise<void> => {
    for (const { repo, main, from, tip } of spans.filter((span) => span.repo !== "root")) {
        try {
            const unmoved = await landSubmodules(services.agentWorktrees.submodulesAt(main, repo, undefined), from, tip, git);
            if (unmoved.length > 0) {
                services.logger.warn({ id, repo, unmoved }, "undo: a submodule stayed where it stood");
            }
        } catch (error) {
            services.logger.warn({ err: error, id, repo }, "undo: the submodules could not be moved with it");
        }
    }
};

/* ---- out ---- */

// What an update holds in one repo, put together over every update that goes, newest first.
const reversalsOf = async (services: UndoDeps, entry: IsolatedAgent, going: readonly UndoableUpdate[], git: GitRunner): Promise<(Reversal & { readonly undone: RepoUndone })[]> => {
    const message = withConversationTrailer(`Agent: ${titled(entry)}`, entry.id);
    const reversals: (Reversal & { readonly undone: RepoUndone })[] = [];
    for (const repo of mainRepos(entry)) {
        const main = services.agentWorktrees.mainDir(repo);
        const work = going.flatMap(({ open }) => open).find((open) => open.repo === repo);
        const commits = going.flatMap((update) => update.commits).filter((commit) => commit.repo === repo);
        if (work === undefined && commits.length === 0) {
            continue;
        }
        const landed = work === undefined ? undefined : await landedOver(main, work.head, work.tip, work.paths, message, git);
        if (landed !== undefined) {
            // Before the files go: from here on nothing else names what was in them.
            await git(main, ["update-ref", undoneRef(entry.placement.branch), landed]);
        }
        const open = work === undefined || landed === undefined ? undefined : { landed, before: work.head, tip: work.tip, files: work.paths.length };
        reversals.push({
            repo,
            main,
            commits,
            ...opt("open", open === undefined ? undefined : { from: open.landed, to: open.before }),
            undone: { repo, commits: [], ...opt("open", open) },
        });
    }
    return reversals;
};

// This press's share of each repo behind what an earlier one left standing, which Land again puts back with it.
const withEarlier = (earlier: Undone | undefined, now: readonly RepoUndone[]): RepoUndone[] => {
    const before = earlier?.repos ?? [];
    return [
        ...before.filter(({ repo }) => !now.some((each) => each.repo === repo)),
        ...now.map((each) => {
            const was = before.find(({ repo }) => repo === each.repo);
            return was === undefined ? each : { repo: each.repo, commits: [...was.commits, ...each.commits], ...opt("open", each.open ?? was.open) };
        }),
    ];
};

const filesOf = (updates: readonly UndoableUpdate[]): number => updates.reduce((count, { shown }) => count + shown.files, 0);

// The record's rows once the work is out: a branch still standing on what its last land took reads as on a main line that
// dropped it, and nothing of a land that was wholly uncommitted counts as in the tree any more.
const rowsWithout = (services: UndoDeps, entry: IsolatedAgent, undone: readonly RepoUndone[], git: GitRunner): Promise<RepoRecord[]> =>
    Promise.all(
        entry.placement.repos.map(async (row) => {
            const taken = undone.find(({ repo }) => repo === row.repo);
            if (taken === undefined || row.landedTip === undefined) {
                return row;
            }
            const main = services.agentWorktrees.mainDir(row.repo);
            const tip = await branchSha(main, entry.placement.branch, git);
            if (tip !== undefined) {
                await git(main, ["update-ref", droppedRef(entry.placement.branch), tip]);
            }
            const onIt = tip !== undefined && (await isAncestor(main, row.landedTip, tip, git));
            return { ...row, ...(onIt ? { base: row.landedTip } : {}), ...(taken.open === undefined ? {} : { landedFrom: row.landedTip }) };
        }),
    );

// The branch onto the main line as it now stands. One that would not go is left for the next turn's own sync, which
// tells its agent.
const catchUp = async (services: UndoDeps, id: string): Promise<void> => {
    const entry = isolated(services, id);
    if (entry === undefined) {
        return;
    }
    try {
        await syncBeforeLand(services.agentWorktrees, { id, title: sharedTitleOf(entry), repos: entry.placement.repos }, services.agents.recordWorktree);
    } catch (error) {
        services.logger.warn({ err: error, id }, "undo: the branch could not be brought onto the main line, its next turn does it");
    }
};

const takeOut = async (services: UndoDeps, entry: IsolatedAgent, keys: readonly string[], press: UndoPress, git: GitRunner): Promise<ReversalOutcome> => {
    await assertOnMainLine(services.agentWorktrees, entry, git);
    const updates = await undoableUpdates(services, entry, git);
    const going = updates.slice(0, keys.length);
    if (going.length !== keys.length || going.some(({ shown }, at) => shown.key !== keys[at])) {
        throw new UndoMovedError();
    }
    const reversals = await reversalsOf(services, entry, going, git);
    const outcome = await reverse([reversals], press.signer, git);
    if ("conflicts" in outcome) {
        return outcome;
    }
    await moveSubmodules(services, entry.id, spansOf(services, outcome.reversed), git);
    const now = reversals.map(({ repo, commits, undone }): RepoUndone => {
        const made = outcome.reversed.find((each) => each.repo === repo)?.commits ?? [];
        return { ...undone, commits: made.map(({ sha, revert }) => ({ sha, revert, subject: commits.find((commit) => commit.sha === sha)?.subject ?? "" })) };
    });
    const earlier = entry.landing.undone;
    const undone: Undone = {
        at: Date.now(),
        by: press.by,
        files: (earlier?.files ?? 0) + filesOf(going),
        left: filesOf(updates.slice(keys.length)),
        repos: withEarlier(earlier, now),
    };
    await services.agents.recordUndone(entry.id, await rowsWithout(services, entry, now, git), undone);
    services.logger.info({ id: entry.id, updates: keys.length, repos: now.map(({ repo }) => repo), left: undone.left }, "landed work undone");
    return outcome;
};

/** Takes the named updates, the conversation's newest, back out of the main tree: all of them, or nothing and why. */
export const undoLanded = (services: UndoDeps, id: string, keys: readonly string[], press: UndoPress, git: GitRunner = defaultGit): Promise<AgentUndoResult> =>
    // The land's own queue without the card saying "Landing": a turn that opens meanwhile waits for it.
    services.conversations.withLandLock(id, async () => {
        const entry = await atRest(services, id, (title) => `before undoing ${title}`);
        if (entry === undefined) {
            return { undone: false };
        }
        const outcome = await onMainTrees(services, entry, () => takeOut(services, entry, keys, press, git));
        if ("conflicts" in outcome) {
            return { undone: false, conflicts: [...outcome.conflicts] };
        }
        await catchUp(services, id);
        await announce(services, entry, outcome.reversed, `Undid ${titled(entry)}`);
        return { undone: true };
    });

/* ---- back in ---- */

// The uncommitted work back on the branch as well, as one commit on where it stands now, so the next turn reads it and
// the next land knows it as landed. Undefined where the branch has no checkout, or no longer takes it.
const backOnBranch = async (services: UndoDeps, id: string, repo: string, landed: string, git: GitRunner): Promise<string | undefined> => {
    if (!(await services.agentWorktrees.attached(id, repo).catch(() => false))) {
        return undefined;
    }
    const checkout = services.agentWorktrees.worktreeDir(id, repo);
    const picked = await runOrAbort(checkout, [...identity(AGENT_GIT_AUTHOR), "cherry-pick", "-m", "1", landed], ["cherry-pick", "--abort"], git);
    return picked.ok ? await headSha(checkout, git) : undefined;
};

const rowsWith = (services: UndoDeps, entry: IsolatedAgent, undone: Undone, git: GitRunner): Promise<RepoRecord[]> =>
    Promise.all(
        entry.placement.repos.map(async (row) => {
            const open = undone.repos.find(({ repo }) => repo === row.repo)?.open;
            if (open === undefined) {
                return row;
            }
            const tip = (await backOnBranch(services, entry.id, row.repo, open.landed, git)) ?? open.tip;
            return { repo: row.repo, base: row.base, landedTip: tip, ...opt("landedHead", await headSha(services.agentWorktrees.mainDir(row.repo), git)), landedAt: Date.now() };
        }),
    );

// The commits first, the newest reversal of all: what was uncommitted had been written over them.
const putBack = async (services: UndoDeps, entry: IsolatedAgent, undone: Undone, press: UndoPress, git: GitRunner): Promise<ReversalOutcome> => {
    await assertOnMainLine(services.agentWorktrees, entry, git);
    const placed = ({ repo }: RepoUndone): Pick<Reversal, "repo" | "main"> => ({ repo, main: services.agentWorktrees.mainDir(repo) });
    const committed = undone.repos
        .filter(({ commits }) => commits.length > 0)
        .map((each): Reversal => ({ ...placed(each), commits: each.commits.toReversed().map(({ revert, subject }) => ({ sha: revert, subject, again: true })) }));
    const open = undone.repos.flatMap((each): Reversal[] => (each.open === undefined ? [] : [{ ...placed(each), commits: [], open: { from: each.open.before, to: each.open.landed } }]));
    const outcome = await reverse([committed, open], press.signer, git);
    if ("reversed" in outcome) {
        await moveSubmodules(services, entry.id, spansOf(services, outcome.reversed), git);
        await services.agents.recordUndone(entry.id, entry.placement.repos, undefined);
        services.logger.info({ id: entry.id, repos: undone.repos.map(({ repo }) => repo) }, "undone work put back");
    }
    return outcome;
};

/** Puts back everything the conversation's Undo took out, answered as a land is: in, or the files that stop it. */
export const redoUndone = (services: UndoDeps, id: string, press: UndoPress, git: GitRunner = defaultGit): Promise<LandResult> =>
    services.conversations.withLandLock(id, async () => {
        const entry = await atRest(services, id, (title) => `before putting back ${title}`);
        const undone = entry?.landing.undone;
        if (entry === undefined || undone === undefined) {
            return { landed: false, changed: false };
        }
        const outcome = await onMainTrees(services, entry, () => putBack(services, entry, undone, press, git));
        if ("conflicts" in outcome) {
            return { landed: false, changed: true, conflicts: [...outcome.conflicts] };
        }
        await catchUp(services, id);
        const caughtUp = isolated(services, id);
        if (caughtUp !== undefined && undone.repos.some(({ open }) => open !== undefined)) {
            await services.agents.recordUndone(id, await rowsWith(services, caughtUp, undone, git), undefined);
            // Uncommitted again, which where lands are committed by themselves is owed its commit like any other.
            if (versionRuleOf((await services.sandboxSettings.get()).rules) !== undefined) {
                settleLandingInBackground(services, id);
            }
        }
        await announce(services, entry, outcome.reversed, `Put back ${titled(entry)}`);
        return { landed: true, changed: true };
    });

/* ---- what follows ---- */

// What a change of the main tree sets in motion, as a land's does (land-by-hand.ts), short of what says work landed.
const announce = async (services: UndoDeps, entry: IsolatedAgent, reversed: readonly Reversed[], label: string): Promise<void> => {
    const { id } = entry;
    const title = opt("title", sharedTitleOf(entry));
    const spans = spansOf(services, reversed);
    services.events.publish("tree.written", { conversationId: id });
    services.events.publish("tree.changed", { label });
    services.events.publish("landing.reversed", { conversationId: id, ...title, repos: spans.map(({ repo, from, tip }) => ({ repo, from, tip })) });
    scheduleRederive(services, id, (await rederiveWrites(spans.map((span) => ({ ...span, kind: "whole" })))) ?? []);
    void services.dependencies
        .reconcileLand({ kind: "land", agentId: id, ...title, branch: entry.placement.branch, repos: spans.map(({ repo, from, main }) => ({ repo, from, dir: main })) })
        .catch((error: unknown) => services.logger.warn({ err: error, id }, "undo: the installed tree could not be reconciled after it"));
    const committed = reversed.flatMap(({ repo, commits }) => (commits.length === 0 ? [] : [repo]));
    void backUp(services, committed).catch((error: unknown) => services.logger.warn({ err: error, id }, "undo: the back-up push could not start"));
};

const backUp = async (services: UndoDeps, repos: readonly string[]): Promise<void> => {
    if (repos.length > 0) {
        await pushLanded(services, (await services.sandboxSettings.get()).rules, repos);
    }
};
