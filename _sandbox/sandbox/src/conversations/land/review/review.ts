import type {
    AgentChange,
    AgentChanges,
    AgentHistory,
    AgentHistoryCommit,
    AgentRepoChanges,
    AgentRepoHistory,
    ScratchPath,
} from "@intentic/sandbox-contract/schemas/git/git";
import type { LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import { defaultGit } from "@intentic/base/git";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import { feedHeadSha } from "../../../git/changes/changes.js";
import { materializedPaths } from "../../../git/changes/changes-porcelain.js";
import { changedPathsOf, checkoutStatus } from "../../../git/changes/checkout-status.js";
import { readBySha } from "../../../git/feed/by-sha.js";
import type { IsolatedAgent, RepoRecord } from "../../registry/agents-store.js";
import { branchOf } from "../branch/branch-repos.js";
import { branchLinesOf } from "../branch/branch-land.js";
import { outsideCheckout } from "../../worktrees/outside-checkout.js";
import { strayStandings } from "../../worktrees/stray-work.js";
import { NO_IGNORED_OUTPUTS, type IgnoredOutputs } from "../../../git/changes/ignored-outputs.js";
import { agentIgnoredOutputs, agentRepoChanges, agentRepoModules, agentRepoReview, anchorOf, presentInMain, type ReviewChange } from "../agent-changes.js";
import { intoOf, landTargetOf } from "../land-target.js";
import { outstandingConflicts } from "../patch/outstanding-conflicts.js";
import { commitsCarrying, type HistoryCommit, historySpanStart } from "../landed-history.js";
import { landingExtensionsOf } from "./review-extensions.js";

// What a conversation's review reads, against main as it stands: the rows still its own, what main absorbed, the scratch
// its live copy keeps, the ignored files it wrote, the conflicts a land would meet, and the commits that carried what
// already landed.

// `config.historyRoot` holds the approvals the extensions landing would turn on are judged against (review-extensions.ts).
export type ReviewDeps = Pick<Services, "agentWorktrees" | "branchCheckouts" | "agents" | "logger"> & { readonly config: Pick<Services["config"], "historyRoot"> };

// The review's `scratch`: repos with none left out, and the field absent when no repo has any.
const scratchField = (scratch: NonNullable<AgentChanges["scratch"]>): Pick<AgentChanges, "scratch"> => {
    const some = scratch.filter((repo) => repo.paths.length > 0);
    return some.length > 0 ? { scratch: some } : {};
};

// The review's `ignored`: repos with nothing to offer left out, `more` only past the listing, and the field absent when
// no repo has any.
const ignoredField = (outputs: readonly { readonly repo: string; readonly outputs: IgnoredOutputs }[]): Pick<AgentChanges, "ignored"> => {
    const some: NonNullable<AgentChanges["ignored"]> = [];
    for (const { repo, outputs: found } of outputs) {
        if (found.paths.length === 0 && found.more === 0) {
            continue;
        }
        const group: NonNullable<AgentChanges["ignored"]>[number] = { repo, paths: found.paths };
        if (found.more > 0) {
            group.more = found.more;
        }
        some.push(group);
    }
    return some.length > 0 ? { ignored: some } : {};
};

// A part of the review read beside its rows, never in their way: one that cannot be read is logged and shown as none.
const beside = async <T>(deps: ReviewDeps, entry: IsolatedAgent, what: string, none: T, read: () => Promise<T>): Promise<T> => {
    try {
        return await read();
    } catch (error) {
        deps.logger.warn({ err: error, id: entry.id }, `agents diff: ${what} unreadable`);
        return none;
    }
};

const NONE: ReadonlySet<string> = new Set();

// Rows the last land already took that main has edited again since: main holds neither the agent's content nor anything
// a land could still apply, so reading presence alone offered Land now for a land that carries nothing, while the board,
// reading the land's own record, already called the agent landed. Taken means outside the outstanding span (what a land
// applies: `landedTip` to the tip, uncommitted work included) and still in main the way landed-presence.ts reads it:
// touched in history since the land's HEAD, or uncommitted in the tree. Work taken out of the tree after the land is
// neither, so it stays outstanding and keeps its Land again. A child that landed into its parent's checkout has no land
// in main to read, and a failed read answers nothing: the row keeps what presence said.
const takenByLastLand = async (
    deps: ReviewDeps,
    entry: IsolatedAgent,
    composed: RepoRecord,
    paths: readonly string[],
): Promise<ReadonlySet<string>> => {
    const { landedTip, landedHead } = composed;
    if (paths.length === 0 || landedTip === undefined || landedHead === undefined || entry.placement.landedInto !== undefined || branchOf(entry.placement, composed.repo) !== undefined) {
        return NONE;
    }
    try {
        const main = deps.agentWorktrees.mainDir(composed.repo);
        const status = await checkoutStatus(main);
        const { head } = status;
        if (head === undefined) {
            return NONE;
        }
        const [outstanding, committed] = await Promise.all([
            agentRepoChanges(deps.agentWorktrees, entry, composed, "outstanding"),
            readBySha("moved", main, [landedHead, head], defaultGit, async () =>
                materializedPaths((await defaultGit(main, ["diff", "--name-only", "--no-renames", "-z", landedHead, head])).stdout),
            ).then((moved) => new Set(moved)),
        ]);
        const dirty = new Set([...changedPathsOf(status), ...status.untracked]);
        const remaining = new Set(outstanding.flatMap((change) => (change.from === undefined ? [change.path] : [change.path, change.from])));
        return new Set(paths.filter((path) => !remaining.has(path) && (committed.has(path) || dirty.has(path))));
    } catch (error) {
        deps.logger.debug({ err: error, repo: composed.repo, id: entry.id }, "agents diff: last land unreadable");
        return NONE;
    }
};

// One repo's part of a review: its rows, the ones main has absorbed, and the scratch its live copy keeps.
const repoReviewOf = async (
    deps: ReviewDeps,
    entry: IsolatedAgent,
    composed: RepoRecord,
): Promise<{ readonly row?: AgentRepoChanges; readonly absorbed: readonly ReviewChange[]; readonly scratch: ScratchPath[] }> => {
    try {
        // Same reading agent-changes.ts uses for the land's totals, so the two cannot disagree.
        const review = await agentRepoReview(deps.agentWorktrees, entry, composed);
        // Before the empty check: a conversation that wrote nothing but scratch still has something to show.
        const { changes, scratch } = review;
        if (changes.length === 0) {
            return { absorbed: [], scratch };
        }
        const present = await presentInMain(
            deps.agentWorktrees,
            entry,
            composed,
            changes.map((change) => change.path),
        );
        const kept = changes.filter((change) => !present.absorbed.has(change.path));
        const absorbed = changes.filter((change) => present.absorbed.has(change.path));
        const taken = await takenByLastLand(
            deps,
            entry,
            composed,
            kept.filter((change) => !present.inWorkspace.has(change.path)).map((change) => change.path),
        );
        // Object.assign, not a spread: `changes` is this call's own array, so nothing needs copying.
        const flagged = kept.map((change): AgentChange =>
            Object.assign(change, { landed: present.inWorkspace.has(change.path) || taken.has(change.path) }),
        );
        if (flagged.length === 0) {
            return { absorbed, scratch };
        }
        const [modules, added] = await Promise.all([
            // Reads the worktree's own layout; /workspace/modules walks /work, missing a new package.
            agentRepoModules(deps.agentWorktrees, entry, composed.repo),
            // Of the rows still its own: a manifest your history already carries is no longer something to approve.
            review.addedDependencies(flagged),
        ]);
        const row: AgentRepoChanges = { repo: composed.repo, branch: entry.placement.branch, changes: flagged, modules };
        // Absent rather than empty, as the contract says: most work adds nothing.
        if (added.length > 0) {
            row.addedDependencies = added;
        }
        return { row, absorbed, scratch };
    } catch (error) {
        // One broken worktree (mid-repair, deleted dir) must not 500 the whole review.
        deps.logger.warn({ err: error, repo: composed.repo, id: entry.id }, "agents diff: repo skipped");
        return { absorbed: [], scratch: [] };
    }
};
// Re-derived, not replayed: the stored refusal is from land time, rows may since be committed. Served as stored
// while a land holds one of its repos, since re-deriving would queue this read behind that land.
export const liveConflicts = async (deps: ReviewDeps, entry: IsolatedAgent): Promise<LandConflict[]> =>
    entry.landing.conflicts === undefined
        ? []
        : entry.placement.repos.some(({ repo }) => deps.agentWorktrees.repoBusy(repo))
          ? entry.landing.conflicts
          : await outstandingConflicts(deps.agentWorktrees, entry, intoOf(await landTargetOf(deps, entry)), await branchLinesOf(deps, entry.placement));
// One pass over a conversation's work: its review, and per repo the rows that review leaves out because main's history
// carries them, which are the history's own. Both routes read one pass (review-cache.ts): each derived its own until
// 2026-12-26, so opening a finished conversation, whose every row is absorbed, counted its lines a second time to run a
// `git log` of 30 ms (21 s for 98 files on a busy machine).
export interface ReviewPass {
    readonly review: AgentChanges;
    readonly absorbed: readonly { readonly repo: string; readonly changes: readonly ReviewChange[] }[];
}

// How a reader comes by its pass: read here and now unless it holds one that still stands.
export type PassReader = (read: () => Promise<ReviewPass>) => Promise<ReviewPass>;
const readNow: PassReader = (read) => read();

// The pass as the conversation stands right now, its repos read side by side and kept in composition order.
const reviewPass = async (deps: ReviewDeps, entry: IsolatedAgent): Promise<ReviewPass> => {
    const parts = await Promise.all(entry.placement.repos.map((composed) => repoReviewOf(deps, entry, composed)));
    const repos = parts.flatMap((part) => (part.row === undefined ? [] : [part.row]));
    const absorbed = entry.placement.repos.flatMap(({ repo }, index) => {
        const changes = parts[index]?.absorbed ?? [];
        return changes.length === 0 ? [] : [{ repo, changes }];
    });
    const scratch = entry.placement.repos.map((composed, index) => ({ repo: composed.repo, paths: parts[index]?.scratch ?? [] }));
    const conflicts = await liveConflicts(deps, entry);
    // Asked of the whole composition, not of the repos that produced rows: a conversation that did all its work
    // on a branch of its own leaves `agent/<id>` empty whenever the turn's carry could not copy it over.
    const elsewhere = await strayStandings(deps.agentWorktrees, entry.id, entry.placement.repos);
    // Tells apart an agent that wrote nothing from one whose every file is committed (AgentChangesSchema).
    const review: AgentChanges = {
        repos,
        absorbed: absorbed.reduce((total, { changes }) => total + changes.length, 0),
        ...scratchField(scratch),
        ...opt("conflicts", conflicts.length > 0 ? conflicts : undefined),
        ...opt("elsewhere", elsewhere.length > 0 ? elsewhere : undefined),
    };
    return { review, absorbed };
};

export const reviewOf = async (deps: ReviewDeps, entry: IsolatedAgent, pass: PassReader = readNow): Promise<AgentChanges> => {
    const [{ review }, outputs, outside] = await Promise.all([
        pass(() => reviewPass(deps, entry)),
        Promise.all(
            entry.placement.repos.map(async (composed) => ({
                repo: composed.repo,
                outputs: await beside(deps, entry, `ignored outputs of ${composed.repo}`, NO_IGNORED_OUTPUTS, () => agentIgnoredOutputs(deps.agentWorktrees, entry, composed)),
            })),
        ),
        // Files the copy holds where it carries no checkout.
        beside(deps, entry, "files outside the checkout", [], () => outsideCheckout(deps.agentWorktrees, deps.agentWorktrees.mainDir("root"), entry.id, entry.placement.repos)),
    ]);
    // Off the memo, like the two above: the approvals it is judged against live outside every tree the memo watches.
    const extensions = await beside(deps, entry, "the extensions this land turns on", [], () => landingExtensionsOf(deps, entry, review.repos));
    return {
        ...review,
        ...ignoredField(outputs),
        ...opt("outside", outside.length > 0 ? outside : undefined),
        ...opt("extensions", extensions.length > 0 ? extensions : undefined),
    };
};

// Where one repo's absorbed rows went: the commits carrying them, and how many no commit accounts for. Span starts at the
// recorded `landedHead` when it still resolves, else the merge-base anchor.
const repoHistoryOf = async (
    deps: ReviewDeps,
    entry: IsolatedAgent,
    composed: RepoRecord,
    absorbed: readonly ReviewChange[],
): Promise<{ readonly history?: AgentRepoHistory; readonly unaccounted: number }> => {
    try {
        const main = deps.agentWorktrees.mainDir(composed.repo);
        const head = await feedHeadSha(main);
        if (head === undefined) {
            return { unaccounted: absorbed.length };
        }
        const byPath = new Map(absorbed.map((change) => [change.path, change]));
        const carriers = async (): Promise<readonly HistoryCommit[]> => {
            // Anchor read only when the recorded head can't serve: rare, saves a merge-base spawn.
            const landed = composed.landedHead === undefined ? undefined : await historySpanStart(main, composed.landedHead, head);
            const from = landed ?? (await anchorOf(entry.placement, main, main, entry.placement.branch, undefined, composed.base));
            return commitsCarrying(main, from, head, [...byPath.keys()]);
        };
        const [carried, modules] = await Promise.all([carriers(), agentRepoModules(deps.agentWorktrees, entry, composed.repo)]);
        const commits = carried.flatMap(({ paths, ...commit }): AgentHistoryCommit[] => {
            const changes = paths.flatMap((path) => byPath.get(path) ?? []);
            return changes.length === 0 ? [] : [{ ...commit, changes }];
        });
        // Absorbed but placed nowhere: reached main by a road other than a commit in this span.
        const unaccounted = absorbed.length - commits.reduce((total, { changes }) => total + changes.length, 0);
        return commits.length === 0 ? { unaccounted } : { history: { repo: composed.repo, commits, modules }, unaccounted };
    } catch (error) {
        // One unreadable repo must not take down the others, same reasoning as the review above.
        deps.logger.warn({ err: error, repo: composed.repo, id: entry.id }, "agents history: repo skipped");
        return { unaccounted: 0 };
    }
};

// Reads the very rows the review filtered out to absorbed, from the same pass, so the two can't disagree.
export const historyOf = async (deps: ReviewDeps, entry: IsolatedAgent, pass: PassReader = readNow): Promise<AgentHistory> => {
    const { absorbed } = await pass(() => reviewPass(deps, entry));
    const parts = await Promise.all(
        entry.placement.repos.flatMap((composed) => {
            const rows = absorbed.find(({ repo }) => repo === composed.repo)?.changes;
            return rows === undefined ? [] : [repoHistoryOf(deps, entry, composed, rows)];
        }),
    );
    return {
        repos: parts.flatMap(({ history }) => (history === undefined ? [] : [history])),
        unaccounted: parts.reduce((total, { unaccounted }) => total + unaccounted, 0),
    };
};
