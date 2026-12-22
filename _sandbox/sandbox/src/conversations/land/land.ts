import { sharedTitleOf } from "../seal/seal-family.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { pathExists } from "@intentic/base/fs";
import type { AgentSpan, LandConflict, LandMode, LandResult } from "@intentic/sandbox-contract/schemas/agents";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { headSha } from "../../git/changes/changes.js";
import { pruneEmptiedDirs } from "../../git/changes/changes-index.js";
import { classifyDelta, type DeltaReport, refusalInto } from "./patch/classify-delta.js";
import { captureWorktreeRemainder } from "../../git/remote/root-repo.js";
import { agentRepoChanges, agentRepoModules, agentRepoWholeAnchor, anchorOf } from "./agent-changes.js";
import { type DiffStat, diffStatOf, sumDiffStats } from "./change-modules.js";
import { branchSha, mainBranchOf } from "../../git/agent-refs.js";
import { withConversationTrailer } from "../../git-identity.js";
import { writeChangesPatch, writePatch } from "./patch/land-patch.js";
import { lockfileInstall, reconcileLockfile } from "./lockfile-reconcile.js";
import { applies, changesByPath, changesNamedIn, type DeltaChange, deltaChanges, gitSaid, refusal } from "./patch/apply-refusal.js";
import { type RederiveWrite, rederiveWrites, UNDERIVED, withoutBuilds } from "./rederive.js";
import { planThreeWay, type ThreeWay, unwrittenThreeWay, writeThreeWay } from "./patch/three-way.js";
import { hiddenBeforeWrites, settleWrites, type Unhidden } from "./unhidden/unhidden.js";
import { opt } from "../../opt.js";
import type { IsolatedAgent, RepoRecord } from "../registry/agents-store.js";
import type { AgentWorktrees } from "../worktrees/worktrees.js";
import type { PerfTracker } from "../../system/resources/perf.js";
import { assertLandable } from "./landable.js";
import { wholeAnchorOf } from "./patch/whole-branch.js";
import { type BranchLines, type BranchOnto, assertBranchDestination, branchOnto, lineDirOf, NO_BRANCH_LINES } from "./branch/branch-land.js";

// Lands a conversation's work into the main tree as uncommitted changes: preserves worktree state as a commit on
// agent/<id>, then applies each repo's anchor..tip patch working-tree-only once every repo in the composition
// preflights clean. Content that already reached main another way is never a conflict, and a remainder that refuses
// only because the last land has left the tree lands as the whole branch instead (patch/whole-branch.ts). A spawned
// child's work lands the same way into its parent's own checkout instead (`into`, land-target.ts): the tree written into
// is the parent's, and what the delta is measured against stays the child's own anchor.
//
// A WRITE IS LANDED ONLY ONCE THE TREE IS READ BACK HOLDING IT (2026-10-20). Every door a land goes through (a turn's
// close, a press, a parent's `merge`, a wake that went away, a runner child) ends in `writePlans`, and there a repo's
// landed tip moves only on a proof read off the tree by content: the written patch now un-applies (its post-image is
// there), or the merge's result is what the tree holds, markers included. A write the tree did not take is that repo's
// conflict, with its tip where it was, so the branch keeps the work and no later catch-up can let it go as landed.

// Wire LandResult plus registry state: `repos` carries advanced landedTips, `diff` is the cumulative anchor->tip stat
// the review itself reads.
export interface LandOutcome extends LandResult {
    readonly repos: RepoRecord[];
    // The parent conversation whose checkout the work was written into instead of the main tree (land-target.ts).
    readonly into?: string;
    readonly diff: DiffStat;
    // Repos whose lockfile could not be regenerated for a manifest the delta changed; the land went ahead without it.
    readonly lockfileFailures?: readonly LockfileFailure[];
    // Each repo the land wrote into the main tree, for its derived files to be written again there once the land is
    // over (rederive.ts afterLand): never inside it, which is a git operation only.
    readonly rederive?: readonly RederiveWrite[];
    // A landed tip moved with nothing written: a net-zero delta (an edit and its revert). The books must keep it or a
    // later land re-reports the delta, but `changed` stays false: nothing reached a tree, so nothing is announced.
    readonly advanced?: true;
    // Ignored files the delta's new ignore rules would have put on show, moved along a rename or kept hidden (unhidden/unhidden.ts).
    readonly unhidden?: readonly Unhidden[];
    // Repos where the land wrote the whole branch rather than the remainder past the last land (wholeBranchPlan), each
    // with the anchor it measured from: what reads the land's span afterwards widens it there (widenedSpan).
    readonly wholeBranch?: readonly { readonly repo: string; readonly from: string }[];
}

export interface LockfileFailure {
    readonly repo: string;
    readonly reason: string;
}

// Re-diffed over the changes' own paths so rename pairing stays coherent; an empty set must return early since a bare
// `--` means no pathspec, not an empty one. Explicit `rm`s finish removals a pathspec diff can silently under-express.
const applyChanges = async (
    main: string,
    from: string,
    tip: string,
    changes: readonly DeltaChange[],
    patchDir: string,
    repo: string,
    git: GitRunner,
): Promise<string | undefined> => {
    if (changes.length === 0) {
        return undefined;
    }
    const patchPath = join(patchDir, `${encodeURIComponent(repo)}.remainder.patch`);
    if ((await writeChangesPatch(main, patchPath, from, tip, changes, git)) === 0) {
        return undefined;
    }
    const removes = changes.flatMap((change) => change.removes);
    // `git apply` prunes what a patch removes itself; an explicit `rm` below leaves its parents for this.
    await git(main, ["apply", patchPath]);
    await Promise.all(
        // `force`: the path is already gone whenever the patch expressed its own removal.
        removes.map(async (path) => await rm(join(main, path), { force: true })),
    );
    await pruneEmptiedDirs(main, removes);
    return patchPath;
};

interface RepoLandTarget {
    // The checkout written into: the main tree's, or the parent's for a child landing into its parent.
    readonly main: string;
    readonly repo: string;
    readonly base: string;
    readonly tip: string;
    // The anchor the patch spans from; what a failed write is re-read against to name its paths.
    readonly from: string;
    // Set where `main` is a branch's checkout: the write is committed there once proven (branch-land.ts).
    readonly onto?: BranchOnto | undefined;
}

type RepoLandWrite =
    | (RepoLandTarget & { readonly kind: "whole"; readonly patchPath: string })
    | (RepoLandTarget & { readonly kind: "subset"; readonly changes: readonly DeltaChange[] })
    | (RepoLandTarget & { readonly kind: "merge"; readonly merge: ThreeWay });

interface RepoLandPlan {
    next: RepoRecord;
    readonly write?: RepoLandWrite;
}

// Locks stay held through both phases, or another request could stage/discard/land between check and write.
// Alphabetical order queues composed lands instead of deadlocking them. A build compiling a main tree's sources is waited
// out first, outside the locks, so a commit is not held behind it too (rederive.ts withoutBuilds).
const withRepoLocks = async <T>({ worktrees, entry, into, lines }: LandRun, task: () => Promise<T>): Promise<T> => {
    const ordered = [...new Set(entry.placement.repos.map(({ repo }) => repo))].sort();
    const acquire = async (index: number): Promise<T> => {
        const repo = ordered[index];
        return repo === undefined ? task() : worktrees.withRepoLock(repo, async () => acquire(index + 1));
    };
    return withoutBuilds(into === undefined ? ordered.map((repo) => lineDirOf(worktrees, lines, repo)) : [], () => acquire(0));
};

const advancedRepo = async (target: RepoLandTarget, git: GitRunner): Promise<RepoRecord> => {
    const landedHead = await headSha(target.main, git);
    return {
        repo: target.repo,
        base: target.base,
        landedTip: target.tip,
        ...(landedHead !== undefined ? { landedHead } : {}),
        landedAt: Date.now(),
    };
};

// Writes one repo's plan, answering the patch a `whole` or `subset` write applied (what its proof un-applies).
const applyRepoWrite = async (write: RepoLandWrite, patchDir: string, git: GitRunner): Promise<string | undefined> => {
    switch (write.kind) {
        case "whole":
            await git(write.main, ["apply", write.patchPath]);
            return write.patchPath;
        case "subset":
            return applyChanges(write.main, write.from, write.tip, write.changes, patchDir, write.repo, git);
        case "merge":
            await writeThreeWay(write.main, write.merge, join(patchDir, `${encodeURIComponent(write.repo)}.merge.patch`), git);
            return undefined;
    }
};

// The paths of a written plan the tree does not hold, read back by content; empty is the proof the land is there. A
// patch is there exactly when it un-applies, and a merge exactly when the tree reads as its result.
const unwrittenPaths = async (write: RepoLandWrite, applied: string | undefined, patchDir: string, git: GitRunner): Promise<string[]> => {
    if (write.kind === "merge") {
        return unwrittenThreeWay(write.main, write.merge, patchDir, encodeURIComponent(write.repo), git);
    }
    const changes = write.kind === "subset" ? write.changes : await deltaChanges(write.main, write.from, write.tip, git);
    const gone = (
        await Promise.all(changes.flatMap((change) => change.removes).map(async (path) => ((await pathExists(join(write.main, path))) ? [path] : [])))
    ).flat();
    const reversed = applied === undefined ? undefined : await refusal(write.main, applied, "reverse", git);
    if (reversed === undefined) {
        return gone;
    }
    const named = changesNamedIn(reversed, changesByPath(changes));
    return [...new Set([...gone, ...(named.size === 0 ? changes : changes.filter((change) => named.has(change))).map((change) => change.path)])];
};

// The conflict a failed write amounts to, read off git's own message. `workspace`: the tree itself stood in the way
// (a directory where the patch puts a symlink), the one reason a person clears by hand. A message naming no path of the
// delta is nothing this can explain, and is rethrown.
const refusedWrite = async (write: RepoLandWrite, error: unknown, git: GitRunner): Promise<LandConflict> => {
    const changes = write.kind === "subset" ? write.changes : await deltaChanges(write.main, write.from, write.tip, git);
    const named = changesNamedIn(gitSaid(error), changesByPath(changes));
    if (named.size === 0) {
        throw error;
    }
    const mainBranch = await mainBranchOf(write.main, git);
    return {
        repo: write.repo,
        paths: changes.filter((change) => named.has(change)).map((change) => ({ path: change.path, reason: "workspace" as const })),
        clean: changes.length - named.size,
        ...(mainBranch !== undefined ? { mainBranch } : {}),
    };
};

// A land's steps, timed: the phase is the perf op, and each step has its own rollup within it, across conversations and
// repositories (perf-rollup.ts spanSubject).
export const landTimings = (perf: Pick<PerfTracker, "track"> | undefined, id: string) =>
    <T>(phase: "prepare" | "plan" | "write" | "finish", step: string, run: () => Promise<T>, repo?: string): Promise<T> =>
        perf === undefined ? run() : perf.track(`agent.land.${phase}`, { id, step, repo }, run);
type LandTimings = ReturnType<typeof landTimings>;

// Everything one land holds constant across its repos; phase one reads it, phase two only the patch dir and runner.
interface LandRun {
    readonly time: LandTimings;
    readonly worktrees: AgentWorktrees;
    readonly entry: IsolatedAgent;
    // The parent whose checkout takes the work instead of the main tree (land-target.ts).
    readonly into: string | undefined;
    readonly mode: LandMode;
    readonly span: AgentSpan;
    readonly lines: BranchLines;
    readonly patchDir: string;
    readonly git: GitRunner;
}

// What phase one decided about one repo.
interface RepoPlanning {
    readonly plan: RepoLandPlan;
    readonly conflict?: LandConflict;
    // A `measure` land deliberately left an outstanding delta on the branch.
    readonly held?: true;
    readonly changed: boolean;
    // The landed tip moves though nothing is written (LandOutcome.advanced).
    readonly advanced?: true;
    // The write carries the whole branch from this anchor, not the remainder (wholeBranchPlan).
    readonly wholeFrom?: string;
    readonly diff: LandOutcome["diff"];
}

const conflictOf = async (main: string, repo: string, report: DeltaReport, git: GitRunner): Promise<LandConflict> => {
    const mainBranch = await mainBranchOf(main, git);
    return { repo, paths: report.blocked, clean: report.clean.length, ...(mainBranch !== undefined ? { mainBranch } : {}) };
};

// Lockfile fixed ahead of the locks, so manifest and lockfile still land as one commit: a resolution can run for minutes
// and touches only the worktree, and every repo's lock held through it would queue the board behind it.
const reconcileLockfiles = async ({ worktrees, entry, git }: LandRun): Promise<LockfileFailure[]> => {
    const failures: LockfileFailure[] = [];
    for (const composed of entry.placement.repos) {
        if (!(await worktrees.attached(entry.id, composed.repo))) {
            continue;
        }
        const reconciled = await reconcileLockfile(
            worktrees.worktreeDir(entry.id, composed.repo),
            composed.landedTip ?? composed.base,
            git,
            lockfileInstall(entry.id),
        );
        if (reconciled.outcome === "failed") {
            failures.push({ repo: composed.repo, reason: reconciled.reason });
        }
    }
    return failures;
};

interface FoundTip {
    readonly tip: string;
    readonly refDir: string;
    // The checkout held nothing past `tip` when it was captured, so the tip alone is the conversation's work here.
    readonly clean: boolean;
}

// The branch tip to land, and where ref-only reads run: the worktree while attached, the main repo after. A retired
// checkout still holds the branch's work via the shared store: not 'nothing to land'. Undefined: no branch at all.
const tipOf = async ({ worktrees, entry, git }: LandRun, repo: string, main: string): Promise<FoundTip | undefined> => {
    const attached = await worktrees.attached(entry.id, repo);
    const worktree = worktrees.worktreeDir(entry.id, repo);
    if (!attached) {
        const tip = await branchSha(main, entry.placement.branch, git);
        return tip === undefined ? undefined : { tip, refDir: main, clean: true };
    }
    // Stages staged/unstaged/untracked alike; a no-op when the only change is a nested repo's gitlink.
    const captured = await captureWorktreeRemainder(
        repo,
        worktree,
        withConversationTrailer(`Agent: ${sharedTitleOf(entry) ?? entry.id}`, entry.id),
        worktrees.mainDir("root"),
        git,
    );
    const tip = await headSha(worktree, git);
    if (tip === undefined) {
        throw new Error(`${worktree} stands on no commit to land`);
    }
    return { tip, refDir: worktree, clean: captured === "clean" };
};

// Totalled by the review's own reader, so the card's count can't disagree with the review; its packages are bucketed
// by the review's own rule, off the tree the review reads them from. A repo the conversation wrote nothing in, most of
// every composition, stands on the commit the review measures from and holds nothing past it: no diff is asked of it.
const cumulativeDiff = async ({ worktrees, entry, git }: LandRun, composed: RepoRecord, { tip, clean }: FoundTip): Promise<DiffStat> => {
    if (clean && (await agentRepoWholeAnchor(worktrees, entry, composed, git)) === tip) {
        return diffStatOf([], [], composed.repo);
    }
    const changes = await agentRepoChanges(worktrees, entry, composed, "cumulative", git);
    return diffStatOf(changes, changes.length === 0 ? [] : await agentRepoModules(worktrees, entry, composed.repo), composed.repo);
};

// `measure`: an outstanding delta stays on the branch; an already-landed match still advances. Every measure is a
// verdict: the same `apply --check` a land's gate runs, so held work is never called ready to land while it would refuse
// (2026-11: a measure judged only work a land had already refused, so every held card read "ready", and the press that
// believed it found the conflict a minute later, 90 times on one sandbox). A delta that applies retires a stored
// refusal; blocked paths report like the real gate. The check writes nothing, and a refusal costs the classifying reads
// a land would spend on it anyway.
const measureRepo = async (
    { patchDir, git }: LandRun,
    composed: RepoRecord,
    target: RepoLandTarget,
    patchPath: string,
): Promise<Pick<RepoPlanning, "plan" | "conflict" | "held" | "advanced">> => {
    const { main, repo, from, tip } = target;
    if (await applies(main, patchPath, "reverse", git)) {
        return { plan: { next: await advancedRepo(target, git) } };
    }
    const refused = await refusal(main, patchPath, "forward", git);
    const report = refused === undefined ? undefined : await classifyDelta(main, from, tip, patchDir, repo, refused, git);
    if (report !== undefined && report.blocked.length > 0) {
        return { plan: { next: composed }, conflict: await conflictOf(main, repo, report, git), held: true };
    }
    // Every refused change was a new file main ignores (classifyDelta): nothing to land, only the books to advance.
    if (report?.ignoredOnly === true && report.clean.length === 0) {
        return { plan: { next: await advancedRepo(target, git) }, advanced: true };
    }
    return { plan: { next: composed }, held: true };
};

// The gate for a `check` or `merge` land: `apply --check` is context-based, so a landed copy matches and an edit to the
// same lines refuses it.
const judgeRepo = async (
    { mode, patchDir, git }: LandRun,
    composed: RepoRecord,
    target: RepoLandTarget,
    patchPath: string,
): Promise<Pick<RepoPlanning, "plan" | "conflict" | "advanced">> => {
    const { main, repo, from, tip } = target;
    const refused = await refusal(main, patchPath, "forward", git);
    if (refused === undefined) {
        return { plan: { next: composed, write: { ...target, kind: "whole", patchPath } } };
    }
    const report = await classifyDelta(main, from, tip, patchDir, repo, refused, git);
    // Atomic failure can mean part is already landed: apply what's outstanding, advance regardless. Refused only on new
    // files main ignores (build output a checkpoint took while its ignore file was gone), there is nothing to write.
    if (report.blocked.length === 0) {
        if (report.ignoredOnly === true && report.clean.length === 0) {
            return { plan: { next: await advancedRepo(target, git) }, advanced: true };
        }
        return { plan: { next: composed, write: { ...target, kind: "subset", changes: report.clean } } };
    }
    // `check` promises a refusal leaves the workspace untouched; only `blocked` is reported.
    if (mode === "check") {
        return { plan: { next: composed }, conflict: await conflictOf(main, repo, report, git) };
    }
    // A merge through the tree as it stands, uncommitted edits and renames included (patch/three-way.ts). What it cannot hand a
    // person as markers holds the repo off whole, named where the merge put it.
    const merged = await planThreeWay(main, from, tip, patchDir, encodeURIComponent(repo), git);
    if (merged.kind === "held") {
        const reasons = new Map(report.blocked.map((conflict) => [conflict.path, conflict.reason]));
        const blocked = merged.paths.map((path) => ({ path, reason: reasons.get(path) ?? ("diverged" as const) }));
        return { plan: { next: composed }, conflict: await conflictOf(main, repo, { blocked, clean: report.clean }, git) };
    }
    // Queued: written only once every other repo also proves it can apply or produce markers.
    return { plan: { next: composed, write: { ...target, kind: "merge", merge: merged.merge } } };
};

// Phase one for one repo: read-only, decides what phase two writes.
const planRepo = async (run: LandRun, composed: RepoRecord): Promise<RepoPlanning> => {
    const { worktrees } = run;
    const { repo } = composed;
    // Where the main line is read, and the tree the patch is written into: the same checkout unless a child lands into
    // its parent's.
    const mainLine = lineDirOf(worktrees, run.lines, repo);
    const main = run.into === undefined ? mainLine : worktrees.worktreeDir(run.into, repo);
    const none = { files: 0, insertions: 0, deletions: 0 };
    if (!(await pathExists(join(main, ".git")))) {
        // Vanished main checkout: surfaced as a conflict, not silently skipped.
        return { plan: { next: composed }, conflict: { repo, paths: [], clean: 0 }, changed: true, diff: none };
    }
    const found = await run.time("plan", "tip", () => tipOf(run, repo, mainLine), repo);
    if (found === undefined) {
        return { plan: { next: composed }, changed: false, diff: none };
    }
    // The card's count reads only the conversation's side, which tipOf has just committed, so it runs beside the main
    // line's reads and the gate rather than ahead of them with every repo lock held.
    const [diff, planned] = await Promise.all([
        run.time("plan", "diff", () => cumulativeDiff(run, composed, found), repo),
        planAgainstMain(run, composed, main, mainLine, found),
    ]);
    return { ...planned, diff };
};

// Repos planned at once: each is read-only in a repository of its own, and every repo's lock is held until the last is
// planned, so the lands and catch-ups queued behind them wait on the sum of a one-by-one pass.
const PLANNED_AT_ONCE = 4;

// Phase one over the composition, in its order. A repo that cannot be planned fails the land as before, once the repos
// being planned beside it are done with their checkouts.
const planRepos = async (run: LandRun): Promise<RepoPlanning[]> => {
    const planned = new Map<string, RepoPlanning>();
    const failures: unknown[] = [];
    await mapPool(run.entry.placement.repos, PLANNED_AT_ONCE, async (composed) => {
        if (failures.length > 0) {
            return;
        }
        try {
            planned.set(composed.repo, await run.time("plan", "repo", () => planRepo(run, composed), composed.repo));
        } catch (error) {
            failures.push(error);
        }
    });
    if (failures.length > 0) {
        throw failures[0];
    }
    return run.entry.placement.repos.flatMap(({ repo }) => planned.get(repo) ?? []);
};

// What main makes of the conversation's delta past its tip: nothing to land, an advance of the books, or the gate's verdict.
const planAgainstMain = async (
    run: LandRun,
    composed: RepoRecord,
    main: string,
    mainLine: string,
    { tip, refDir }: FoundTip,
): Promise<Omit<RepoPlanning, "diff">> => {
    const { git } = run;
    const { repo, base } = composed;
    const from = await run.time("plan", "anchor", () => anchorOf(run.entry.placement, refDir, mainLine, tip, run.span === "cumulative" ? undefined : composed.landedTip, base, git), repo);
    if (tip === from) {
        // Ancestry alone can mean landed; still persisted, or the review re-offers this delta forever. Nothing is written
        // by this land, so it is an advance of the books and never `changed`: a door that reads `changed` as "it is in
        // the tree now" would say so of a land that wrote nothing (a parent's second `merge`, 2026-10-20).
        const moved = (composed.landedTip ?? base) !== tip;
        return moved ? { plan: { next: { repo, base, landedTip: tip } }, changed: false, advanced: true } : { plan: { next: composed }, changed: false };
    }
    const target = { main, repo, base, tip, from, onto: branchOnto(run.lines.get(repo)) } satisfies RepoLandTarget;
    const patchPath = join(run.patchDir, `${encodeURIComponent(repo)}.patch`);
    if ((await run.time("plan", "patch", () => writePatch(main, patchPath, [from, tip, ...UNDERIVED], git), repo)) === 0) {
        // Net-zero delta: nothing to apply, but the tip must advance or a future land re-reports it.
        return { plan: { next: { repo, base, landedTip: tip } }, changed: false, advanced: true };
    }
    assertBranchDestination(run.entry.placement, target.onto, repo);
    const judge = run.mode === "measure" ? measureRepo : judgeRepo;
    const judged = await run.time("plan", "judge", () => judge(run, composed, target, patchPath), repo);
    const whole = refusedRemainder(judged) ? await run.time("plan", "whole", () => wholeBranchPlan(run, composed, target, refDir, mainLine), repo) : undefined;
    // Nothing but ignored new files refused: written nowhere, so never `changed` (the tip === from case above).
    if (whole === undefined && judged.advanced === true) {
        return { ...judged, changed: false };
    }
    return { ...(whole ?? judged), changed: true };
};

// Whether the remainder's verdict is one no rebase clears by itself: a refusal, or a merge that left markers.
const refusedRemainder = (judged: Pick<RepoPlanning, "plan" | "conflict">): boolean =>
    judged.conflict !== undefined || (judged.plan.write?.kind === "merge" && judged.plan.write.merge.conflicted.length > 0);

// The whole branch in place of a remainder that refused, when it goes in clean (patch/whole-branch.ts); undefined keeps
// the remainder's own verdict. Judged as a `check` even for a `merge` land: markers over work the person took out
// would be a worse answer than the remainder's own.
const wholeBranchPlan = async (
    run: LandRun,
    composed: RepoRecord,
    target: RepoLandTarget,
    refDir: string,
    mainLine: string,
): Promise<Pick<RepoPlanning, "plan" | "conflict" | "held" | "wholeFrom"> | undefined> => {
    if (run.span !== "outstanding") {
        return undefined;
    }
    const { git } = run;
    const from = await wholeAnchorOf(run.entry.placement, refDir, mainLine, target.tip, target.from, composed.landedTip, composed.base, git);
    if (from === undefined) {
        return undefined;
    }
    const patchPath = join(run.patchDir, `${encodeURIComponent(target.repo)}.whole.patch`);
    if ((await writePatch(target.main, patchPath, [from, target.tip, ...UNDERIVED], git)) === 0) {
        return undefined;
    }
    const whole = { ...target, from };
    const judged = run.mode === "measure" ? await measureRepo(run, composed, whole, patchPath) : await judgeRepo({ ...run, mode: "check" }, composed, whole, patchPath);
    if (judged.conflict !== undefined) {
        return undefined;
    }
    return judged.plan.write === undefined ? judged : { ...judged, wholeFrom: from };
};

// One planned write, then the proof it is there: the only place a repo's landed tip moves for something written. A
// write the tree refused, or took and does not hold, is that repo's conflict instead, its tip unmoved.
const landWrite = async (
    write: RepoLandWrite,
    { patchDir, git, time }: LandRun,
): Promise<{ readonly landed: RepoRecord; readonly resolving?: string[] } | { readonly conflict: LandConflict }> => {
    let applied: string | undefined;
    try {
        applied = await time("write", "apply", () => applyRepoWrite(write, patchDir, git), write.repo);
    } catch (error) {
        return { conflict: await refusedWrite(write, error, git) };
    }
    const unwritten = await time("write", "proof", () => unwrittenPaths(write, applied, patchDir, git), write.repo);
    if (unwritten.length > 0) {
        const blocked = unwritten.map((path) => ({ path, reason: "workspace" as const }));
        return { conflict: await conflictOf(write.main, write.repo, { blocked, clean: [] }, git) };
    }
    const landed = await advancedRepo(write, git);
    return write.kind === "merge" && write.merge.conflicted.length > 0 ? { landed, resolving: [...write.merge.conflicted] } : { landed };
};

// Phase two: preflight passed under held locks; every plan written and proven, then every tip stamped as one outcome.
// A write that did not land ends the pass as that repo's conflict, the repos already landed keeping their advance,
// rather than as a throw that names nothing.
const writePlans = async (
    plans: readonly RepoLandPlan[],
    run: LandRun,
): Promise<{ repos: RepoRecord[]; conflicts: LandConflict[]; resolving: { repo: string; paths: string[] }[] }> => {
    const conflicts: LandConflict[] = [];
    // Filled only by a `merge` land.
    const resolving: { repo: string; paths: string[] }[] = [];
    for (const plan of plans) {
        if (plan.write === undefined) {
            continue;
        }
        const written = await landWrite(plan.write, run);
        if ("conflict" in written) {
            conflicts.push(written.conflict);
            break;
        }
        plan.next = written.landed;
        if (written.resolving !== undefined) {
            resolving.push({ repo: plan.write.repo, paths: written.resolving });
        }
    }
    return { repos: plans.map(({ next }) => next), conflicts, resolving };
};

export const landAgent = async (
    worktrees: AgentWorktrees,
    entry: IsolatedAgent,
    mode: LandMode = "check",
    // 'outstanding' for automatic lands; 'cumulative' re-measures from base, the only rung that still sees a discard.
    span: AgentSpan = "outstanding",
    // The parent whose checkout takes the work instead of the main tree (land-target.ts); undefined for the main tree.
    into: string | undefined = undefined,
    // The checkouts of the branches a repo lands onto instead (branch-land.ts branchLinesOf), each refreshed already.
    lines: BranchLines = NO_BRANCH_LINES,
    git: GitRunner = defaultGit,
    perf?: Pick<PerfTracker, "track">,
): Promise<LandOutcome> => {
    // Before anything is read: a checkout that cannot be landed from or into stops here with a plain reason.
    const time = landTimings(perf, entry.id);
    await time("prepare", "landable", () => assertLandable(worktrees, entry, into, git));
    const run: LandRun = {
        time,
        worktrees,
        entry,
        into,
        mode,
        span,
        lines,
        // One temp dir for this run's patch files, removed whole in the finally.
        patchDir: await mkdtemp(join(tmpdir(), "intentic-land-")),
        git,
    };
    try {
        const lockfileFailures = await time("prepare", "lockfiles", () => reconcileLockfiles(run));
        const outcome = await withRepoLocks<LandOutcome>(
            run,
            async () => {
                // Phase one: read-only, computes every repo's plan; nothing is written if any repo conflicts.
                const plannings = await planRepos(run);
                const diff = sumDiffStats(plannings.map((planning) => planning.diff));
                const changed = plannings.some((planning) => planning.changed);
                // Only where nothing else moved: a land that also wrote is plainly `changed`, and records its tips anyway.
                const advanced = !changed && plannings.some((planning) => planning.advanced === true) ? { advanced: true as const } : {};
                const held = plannings.some((planning) => planning.held === true);
                const conflicts = refusalInto(
                    plannings.flatMap((planning) => (planning.conflict === undefined ? [] : [planning.conflict])),
                    into,
                );
                // A refusal returns the original repo records, so a later land still applies the whole composed change.
                const target = into === undefined ? {} : { into };
                if (conflicts.length > 0) {
                    return { landed: false, changed, repos: [...entry.placement.repos], diff, conflicts, ...target };
                }
                const hidden = into === undefined ? await time("write", "hidden", () => hiddenBeforeWrites(plannings.map(({ plan }) => (plan.write?.onto === undefined ? plan.write : undefined)), git)) : [];
                const written = await writePlans(plannings.map(({ plan }) => plan), run);
                const resolving = written.resolving.length > 0 ? { resolving: written.resolving } : {};
                const unhidden = opt("unhidden", await time("write", "settle", () => settleWrites(hidden, new Set(written.conflicts.map(({ repo }) => repo)), git)));
                if (written.conflicts.length > 0) {
                    return { landed: false, changed, repos: written.repos, diff, conflicts: refusalInto(written.conflicts, into), ...resolving, ...unhidden, ...target };
                }
                // Every write went through: the main tree derives its own files from them, after this land (rederive.ts).
                const rederive = opt("rederive", into === undefined ? rederiveWrites(plannings.map(({ plan }) => (plan.write?.onto === undefined ? plan.write : undefined))) : undefined);
                const wholeBranch = plannings.flatMap(({ plan, wholeFrom }) => (wholeFrom === undefined || plan.write === undefined ? [] : [{ repo: plan.write.repo, from: wholeFrom }]));
                const whole = opt("wholeBranch", wholeBranch.length > 0 ? wholeBranch : undefined);
                return { landed: !held, changed, repos: written.repos, diff, ...advanced, ...resolving, ...(held ? { held: true } : {}), ...rederive, ...unhidden, ...whole, ...target };
            },
        );
        return lockfileFailures.length === 0 ? outcome : { ...outcome, lockfileFailures };
    } finally {
        await rm(run.patchDir, { recursive: true, force: true });
    }
};
