import { undefinedIfMissing } from "@intentic/base/errors";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AddedDependencies, AgentChange, GitChange, ScratchPath, WorkspaceModule } from "@intentic/sandbox-contract/schemas/git/git";
import type { AgentSpan } from "@intentic/sandbox-contract/schemas/agents";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { changesAgainstBase, changesBetweenRefs, feedHeadSha } from "../../git/changes/changes.js";
import { materializedPaths, parseNumstatZ, type StatusV2 } from "../../git/changes/changes-porcelain.js";
import { changedPathsOf, checkoutStatus, uncommittedPaths } from "../../git/changes/checkout-status.js";
import { scratchOf, scratchScopeOf } from "../../git/changes/scratch.js";
import { ignoredOutputsOf, ignoredSkipOf, NO_IGNORED_OUTPUTS, type IgnoredOutputs } from "../../git/changes/ignored-outputs.js";
import { refAgainstRef, type Sides, withCodeCounts, worktreeAgainstRef } from "../../git/changes/code-counts.js";
import { revisionsOf } from "./review/review-revisions.js";
import { readModules } from "../../workspace/deps/modules.js";
import type { IsolatedAgent, RepoRecord } from "../registry/agents-store.js";
import { branchSha } from "../../git/agent-refs.js";
import { isAncestor, mergeBaseOf, treesOf } from "../../git/feed/ancestry.js";
import { readBySha } from "../../git/feed/by-sha.js";
import { addedNames, declaredDependencies, isManifest } from "./manifest-dependencies.js";
import type { AgentWorktrees } from "../worktrees/worktrees.js";
import { UNDERIVED } from "./rederive.js";

// Single source for an agent's changed-lines count, shared by the review's live diff and the fleet card's snapshot
// taken at each land, so both report the same number.

// Where the main line stood under a branch: its merge-base with main (`merged`), unless main was rewritten behind `base`,
// the main-line commit the branch was cut from or last synced onto. A reset or force-push that drops main-line commits
// drags the merge-base back past them, and every branch cut on top of them would then claim them as its own work: one
// owner's `git reset --hard origin/main` re-offered a dropped commit on every finished conversation. So while the branch
// still descends from `base` and `base` sits ahead of the merge-base, `base` is the floor. A merge-base ahead of `base`
// (main merged the branch by hand, or a sync has not recorded where it moved) keeps winning, as does an unreadable `base`.
export const mainLineUnder = async (dir: string, merged: string, base: string, tip: string, git: GitRunner = defaultGit): Promise<string> => {
    if (merged === base || merged === tip) {
        return merged;
    }
    return (await isAncestor(dir, merged, base, git)) && (await isAncestor(dir, base, tip, git)) ? base : merged;
};

// Anchor for measuring an agent's delta: `landedTip` for the incremental remainder, otherwise where the branch sits on
// the main line (mainLineUnder). The recorded base alone is a last resort: a rebase by hand invalidates it while the
// merge-base moves with the sync.
export const checkpointOf = async (
    // Worktree while the checkout is attached, main repo once retired; the object store is shared either way.
    dir: string,
    main: string,
    tip: string,
    landedTip: string | undefined,
    base: string,
    git: GitRunner = defaultGit,
): Promise<string> => {
    const head = await feedHeadSha(main, git);
    // Undefined for an unborn main and for unrelated histories: no commit of the main line sits under the branch. Asked in
    // the main repo, so what every conversation asks of the same commits is one answer.
    const merged = head === undefined || head === tip ? head : await mergeBaseOf(main, head, tip, git);
    const floor = merged === undefined ? undefined : await mainLineUnder(dir, merged, base, tip, git);
    // Valid only while the branch descends from landedTip and the main line sits behind it; otherwise the main line wins.
    if (landedTip !== undefined && (await isAncestor(dir, landedTip, tip, git))) {
        return floor === undefined || (await isAncestor(dir, floor, landedTip, git)) ? landedTip : floor;
    }
    return floor ?? base;
};

// The anchor for a conversation's own delta, whichever line its branch stands on. A spawned child cut from its parent's
// checkout (placement.parent) measures from its last land's tip while the branch still descends from it, else from the
// parent commit it sits on (`base`, moved by each sync onto the parent), never from the main line: the parent's own
// commits under it are the parent's work, not the child's. Every other branch measures as checkpointOf says.
export const anchorOf = async (
    placement: { readonly parent?: string | undefined },
    dir: string,
    main: string,
    tip: string,
    landedTip: string | undefined,
    base: string,
    git: GitRunner = defaultGit,
): Promise<string> => {
    if (placement.parent === undefined) {
        return checkpointOf(dir, main, tip, landedTip, base, git);
    }
    return landedTip !== undefined && (await isAncestor(dir, landedTip, tip, git)) ? landedTip : base;
};

// Compares trees, not shas: a rebase can leave two commits that cancel out with nothing changed, and this reads the
// same answer `git diff` would give.
export const carriesContent = async (dir: string, from: string, tip: string, git: GitRunner = defaultGit): Promise<boolean> => {
    if (from === tip) {
        return false;
    }
    try {
        const [fromTree, tipTree] = await treesOf(dir, [from, tip], git);
        return fromTree !== tipTree;
        // allow(silent-catch): An unreadable revision is treated as changed so landing surfaces the real error.
    } catch {
        // An unresolvable sha is not an emptiness claim; report content as changed and let land surface the real error.
        return true;
    }
};

// Whether everything a branch changed since `from` is in `head` already: merged into it, the branch would change
// nothing. Where carriesContent asks whether two trees are the same, this asks whether one holds the other's change, so
// work brought in by hand onto a main line that moved on still reads as brought in. It costs a merge, so only work a
// refused land holds asks it (standing.ts). A conflicting merge exits non-zero, which is the same no.
export const absorbedIn = async (dir: string, from: string, head: string, tip: string, git: GitRunner = defaultGit): Promise<boolean> => {
    try {
        const merged = (await git(dir, ["merge-tree", "--write-tree", `--merge-base=${from}`, head, tip])).stdout.trim().split("\n")[0];
        const [headTree] = await treesOf(dir, [head], git);
        return merged !== undefined && merged !== "" && merged === headTree;
        // allow(silent-catch): a merge that conflicts, or a revision git cannot read, is no proof the work is there.
    } catch {
        return false;
    }
};

// How many lines differ between two revisions, per path. A binary path that differs cannot be measured, so it counts as
// infinitely far.
const differingLines = async (dir: string, from: string, to: string, git: GitRunner): Promise<ReadonlyMap<string, number>> => {
    const stats = parseNumstatZ((await git(dir, ["diff", "--numstat", "-z", "--no-renames", from, to, ...UNDERIVED])).stdout);
    return new Map(
        [...stats].map(([path, { additions, deletions }]) => [path, additions === undefined || deletions === undefined ? Number.POSITIVE_INFINITY : additions + deletions]),
    );
};

// Whether `line` holds what a branch changed since `from`, even where it was changed again on the way in. A path counts
// when `line` holds the branch's version exactly, or reads nearer it than the version the branch started from: fewer of
// its lines differ from the branch's than from the start. Every path the branch changed has to count. absorbedIn asks for
// the change exactly; this one also accepts a port by hand that was edited on top. On 2026-12-02 a parent applied a held
// child's diff with `git apply -3`, kept editing those files, and landed without `settle`, and the child read `conflict`
// for good. Work the line never took still fails: a path the line left alone, or edited on its own, reads nearer the
// start. A binary path counts only when the line holds the branch's version exactly. Only a refused land asks this, and
// only of the parent line its work was headed for (standing.ts).
export const portedInto = async (dir: string, from: string, line: string, tip: string, git: GitRunner = defaultGit): Promise<boolean> => {
    try {
        const paths = materializedPaths((await git(dir, ["diff", "--name-only", "--no-renames", "-z", from, tip, ...UNDERIVED])).stdout);
        const [left, moved] = await Promise.all([differingLines(dir, tip, line, git), differingLines(dir, from, line, git)]);
        return paths.length > 0 && paths.every((path) => !left.has(path) || (left.get(path) ?? 0) < (moved.get(path) ?? 0));
        // allow(silent-catch): a revision git cannot read is no proof the work is there.
    } catch {
        return false;
    }
};

// One repo's changes in the shape the Changes panel renders, from the checkout when attached or the two main-repo refs
// otherwise, decided by attachment rather than archivedAt. Held scratch is no change: no capture will commit it.
export const agentRepoChanges = async (
    worktrees: AgentWorktrees,
    entry: IsolatedAgent,
    composed: RepoRecord,
    span: AgentSpan,
    git: GitRunner = defaultGit,
): Promise<GitChange[]> => {
    const { dir, attached, from, tip, scratch } = await agentRepoScope(worktrees, entry, composed, span, git);
    return attached ? changesAgainstBase(dir, from, scratch, git) : changesBetweenRefs(worktrees.mainDir(composed.repo), from, tip, git);
};

// Where a conversation's branch stands, by sha. Read before the anchor (2026-12-22): asked by the branch's name, an
// anchor could not see that a repo the conversation never wrote in stands on the main line's own tip, and spent a
// `merge-base` to hear it, for every such repo of every review. A branch nothing holds keeps its name, for git to refuse.
const branchTip = async (main: string, entry: IsolatedAgent, git: GitRunner): Promise<string> =>
    (await branchSha(main, entry.placement.branch, git)) ?? entry.placement.branch;

// The checkout a repo of a conversation is read from (its worktree while attached, else the main repo) and the anchor its
// change is measured from, resolved together so the two cannot diverge.
const measuredIn = async (worktrees: AgentWorktrees, entry: IsolatedAgent, composed: RepoRecord, span: AgentSpan, git: GitRunner) => {
    const main = worktrees.mainDir(composed.repo);
    const attached = await worktrees.attached(entry.id, composed.repo);
    const dir = attached ? worktrees.worktreeDir(entry.id, composed.repo) : main;
    const landedTip = span === "outstanding" ? composed.landedTip : undefined;
    const tip = await branchTip(main, entry, git);
    return { dir, attached, tip, from: await anchorOf(entry.placement, dir, main, tip, landedTip, composed.base, git) };
};

/** The commit a repo's outstanding change is measured from, as the land and the review measure it: for a subagent, the
 *  parent's work it was cut from (or its last land), so a check of its change is not charged with its siblings'. */
export const agentRepoAnchor = async (worktrees: AgentWorktrees, entry: IsolatedAgent, composed: RepoRecord, git: GitRunner = defaultGit): Promise<string> =>
    (await measuredIn(worktrees, entry, composed, "outstanding", git)).from;

/** Where a repo's whole output starts, as the review lists it (`cumulative`): the main line under the branch, or for a
 *  subagent the parent's work it was cut from, never a land's tip. What a fresh session on this work is told to read. */
export const agentRepoWholeAnchor = async (worktrees: AgentWorktrees, entry: IsolatedAgent, composed: RepoRecord, git: GitRunner = defaultGit): Promise<string> =>
    (await measuredIn(worktrees, entry, composed, "cumulative", git)).from;

// The same with the scratch held out of the rows. Only a live copy has any: a retired one's went with it. Scratch is
// untracked, so a copy whose status names no untracked file holds none, and the walk that looks for it is not taken.
const agentRepoScope = async (worktrees: AgentWorktrees, entry: IsolatedAgent, composed: RepoRecord, span: AgentSpan, git: GitRunner) => {
    const measured = await measuredIn(worktrees, entry, composed, span, git);
    const holdsUntracked = measured.attached && (await checkoutStatus(measured.dir, git)).untracked.length > 0;
    const scratch: ScratchPath[] = holdsUntracked ? await scratchOf(measured.dir, await scratchScopeOf(composed.repo, worktrees.mainDir("root")), git) : [];
    return { ...measured, scratch };
};

// The ignored files a repo's live copy holds that the main tree lacks or holds differently (ignored-outputs.ts); none
// once the copy is gone, since they went with it. Asked only by the review: a land never carries them.
export const agentIgnoredOutputs = async (
    worktrees: AgentWorktrees,
    entry: IsolatedAgent,
    composed: RepoRecord,
    git: GitRunner = defaultGit,
): Promise<IgnoredOutputs> => {
    if (!(await worktrees.attached(entry.id, composed.repo))) {
        return NO_IGNORED_OUTPUTS;
    }
    const skip = await ignoredSkipOf(composed.repo, worktrees.mainDir("root"));
    return ignoredOutputsOf(worktrees.worktreeDir(entry.id, composed.repo), worktrees.mainDir(composed.repo), skip, git);
};

// A review row: a change with the revision a reviewed mark is held against (review/review-revisions.ts).
export type ReviewChange = GitChange & Pick<AgentChange, "revision">;

// A repo's review: its rows, plus the scratch its live copy keeps out of every land.
export interface AgentRepoReview {
    readonly changes: ReviewChange[];
    readonly scratch: ScratchPath[];
    // The new dependency names of the manifests among `rows`, read against the same anchor and tree as `changes`.
    // Asked, not carried: only the review wants it, and only of the rows still its own.
    readonly addedDependencies: (rows: readonly GitChange[]) => Promise<AddedDependencies[]>;
}

// The review's rows, each with its code-only +/- count and its revision, the two read side by side. `range` is the diff
// the rows came from (revisionsOf).
const reviewRows = async (dir: string, rows: GitChange[], sides: (change: GitChange) => Sides, range: readonly string[], git: GitRunner): Promise<ReviewChange[]> => {
    const [counted, revisions] = await Promise.all([
        withCodeCounts(dir, rows, sides),
        // allow(silent-catch): rows without a revision are versioned by their counts, as an older daemon's are.
        revisionsOf(dir, range, rows, git).catch((): string[] => []),
    ]);
    return counted.map((change, index) => {
        const revision = revisions[index];
        return revision === undefined ? change : { ...change, revision };
    });
};

// Same cumulative rows as the review, each carrying the code-only +/- count from git/code-counts.ts and its revision.
// Only the review pays for these; the fleet card sums git's own totals instead of walking every file's tokens.
export const agentRepoReview = async (
    worktrees: AgentWorktrees,
    entry: IsolatedAgent,
    composed: RepoRecord,
    git: GitRunner = defaultGit,
): Promise<AgentRepoReview> => {
    const { dir, attached, from, tip, scratch } = await agentRepoScope(worktrees, entry, composed, "cumulative", git);
    const main = worktrees.mainDir(composed.repo);
    if (!attached) {
        return {
            changes: await reviewRows(main, await changesBetweenRefs(main, from, tip, git), refAgainstRef(from, tip), [from, tip], git),
            scratch,
            addedDependencies: (rows) => addedDependenciesOf(main, from, tip, rows, git),
        };
    }
    return {
        changes: await reviewRows(dir, await changesAgainstBase(dir, from, scratch, git), worktreeAgainstRef(dir, from), [from], git),
        scratch,
        addedDependencies: (rows) => addedDependenciesOf(dir, from, undefined, rows, git),
    };
};

// A row whose manifest may now declare something it did not: a deleted one takes nothing on.
const ADDING: ReadonlySet<GitChange["status"]> = new Set(["added", "modified", "renamed", "type-changed"]);

// A file's text at a rev-spec (`<sha>:<path>`), undefined where that rev does not hold it.
const textAt = async (dir: string, spec: string, git: GitRunner): Promise<string | undefined> => {
    try {
        return (await git(dir, ["cat-file", "-p", spec])).stdout;
    } catch (error) {
        console.warn("Could not read a revision's file", error);
        return undefined;
    }
};

const textOnDisk = async (path: string): Promise<string | undefined> => {
    return readFile(path, "utf8").catch(undefinedIfMissing);
};

const NOTHING_DECLARED: ReadonlyMap<string, string> = new Map();

// Read as the manifest at `path` says it is, even for a rename's earlier self under another name.
const declaredIn = async (path: string, text: Promise<string | undefined>): Promise<ReadonlyMap<string, string> | undefined> => {
    const read = await text;
    return read === undefined ? undefined : declaredDependencies(path, read);
};

// One manifest's new names; undefined when it gained none, or when either side cannot be read as that manifest.
const manifestAdditions = async (
    dir: string,
    from: string,
    tip: string | undefined,
    row: GitChange,
    git: GitRunner,
): Promise<AddedDependencies | undefined> => {
    const [before, after] = await Promise.all([
        // Only an added file has no earlier self, and that declares nothing; a rename's is under its old name. Any other
        // row missing at the anchor is left out rather than read as empty, which would list its every dependency as new.
        row.status === "added" ? NOTHING_DECLARED : declaredIn(row.path, textAt(dir, `${from}:${row.from ?? row.path}`, git)),
        declaredIn(row.path, tip === undefined ? textOnDisk(join(dir, row.path)) : textAt(dir, `${tip}:${row.path}`, git)),
    ]);
    if (before === undefined || after === undefined) {
        return undefined;
    }
    const added = addedNames(before, after);
    return added.length > 0 ? { path: row.path, added } : undefined;
};

// Per changed manifest, the dependency names it declares now and did not at `from`: one entry per manifest that gained
// any, by path. Only the manifests among `rows` are read, two reads each, so the ordinary review costs nothing extra.
// `tip` is the rev holding the current file, undefined to read the checkout's own file on disk (uncommitted work
// included, as the rows are).
const addedDependenciesOf = async (
    dir: string,
    from: string,
    tip: string | undefined,
    rows: readonly GitChange[],
    git: GitRunner = defaultGit,
): Promise<AddedDependencies[]> => {
    const manifests = rows.filter((row) => ADDING.has(row.status) && isManifest(row.path));
    const read = await Promise.all(manifests.map((row) => manifestAdditions(dir, from, tip, row, git)));
    // Paths are unique within a repo, so no two entries compare equal.
    return read.filter((entry): entry is AddedDependencies => entry !== undefined).sort((a, b) => (a.path < b.path ? -1 : 1));
};

// What the main tree currently holds for each path, not a diff between two shas: a land copies content into the main
// working tree without moving any ref, so a sha-based delta cannot tell accepted, kept-uncommitted, and discarded
// apart.
// - absorbed: main's HEAD already holds this content; no longer a difference.
// - inWorkspace: the main working tree holds it, committed or not; the review's `landed`.
// - neither: discarded, reverted, or never landed; what remains for `Land now`.
export interface MainPresence {
    // Paths whose content main's history already carries; no longer a difference against main.
    readonly absorbed: ReadonlySet<string>;
    // Paths the main working tree holds right now, committed or not; the review's `landed`.
    readonly inWorkspace: ReadonlySet<string>;
}

const NO_PATHS: ReadonlySet<string> = new Set();

// One `-z` listing as a set, with each path copied out of git's stdout via materializedPaths, since a sliced string
// would pin the whole buffer.
const pathSet = async (dir: string, args: readonly string[], git: GitRunner): Promise<ReadonlySet<string>> =>
    new Set(materializedPaths((await git(dir, args)).stdout));

// Matches untracked paths against the branch tree by content, since `git diff` misses untracked files and name alone
// would misclassify a rewritten one; a hash mismatch stays outstanding, never falsely absorbed.
const HASH_CHUNK = 100;
const untrackedMatches = async (main: string, tip: string, paths: readonly string[], git: GitRunner): Promise<ReadonlySet<string>> => {
    const matched = new Set<string>();
    for (let cursor = 0; cursor < paths.length; cursor += HASH_CHUNK) {
        const batch = paths.slice(cursor, cursor + HASH_CHUNK);
        try {
            // `ls-tree` answers only for paths in the tree; a path the branch lacks comes back absent, not a failure.
            const [onDisk, inTree] = await Promise.all([
                git(main, ["hash-object", "--", ...batch]),
                git(main, ["ls-tree", "-z", "--full-name", tip, "--", ...batch]),
            ]);
            const hashes = onDisk.stdout.trim().split("\n");
            const tree = new Map(
                materializedPaths(inTree.stdout).map((record) => {
                    // `<mode> SP <type> SP <sha> TAB <path>`
                    const tab = record.indexOf("\t");
                    return [record.slice(tab + 1), record.slice(0, tab).split(" ")[2] ?? ""] as const;
                }),
            );
            for (const [index, path] of batch.entries()) {
                const hash = hashes[index];
                if (hash !== undefined && hash !== "" && tree.get(path) === hash) {
                    matched.add(path);
                }
            }
            // allow(silent-catch): An unreadable batch stays outstanding; it is never falsely counted as absorbed.
        } catch {
            // A vanished file or bad ref leaves this batch reported as outstanding, not falsely absorbed.
        }
    }
    return matched;
};

// Nothing known: every row differs, none is in the tree; the safe answer when the probe could not run.
const NOTHING: MainPresence = { absorbed: NO_PATHS, inWorkspace: NO_PATHS };

// Probes main for path presence; on any read failure it must not silently answer as if it had looked, and fails to the
// safe side: every row kept, none marked absorbed, since a Land-now no-op costs nothing.
export const presentInMain = async (
    worktrees: AgentWorktrees,
    entry: IsolatedAgent,
    composed: RepoRecord,
    paths: readonly string[],
    git: GitRunner = defaultGit,
): Promise<MainPresence> => {
    if (paths.length === 0) {
        return NOTHING;
    }
    try {
        const attached = await worktrees.attached(entry.id, composed.repo);
        const main = worktrees.mainDir(composed.repo);
        const dir = attached ? worktrees.worktreeDir(entry.id, composed.repo) : undefined;
        return await presenceOf(main, dir, await branchTip(main, entry, git), paths, git);
    } catch {
        return NOTHING;
    }
};

// Paths named to one `diff` beyond which the whole tree is compared instead, well under the kernel's argument limit.
const NAMED_PATHS = 500;

// Which of `paths` read differently in main's index and working tree than in `tip`. A path main holds as its HEAD does
// differs exactly where HEAD's does, which two commits already say (`vsHead`), so only the ones main holds uncommitted
// are compared on disk: usually none, where every review compared the whole tree (2026-12-25).
const differingOnDisk = async (
    main: string,
    tip: string,
    paths: ReadonlySet<string>,
    status: StatusV2,
    vsHead: ReadonlySet<string>,
    git: GitRunner,
): Promise<ReadonlySet<string>> => {
    const uncommitted = new Set([...changedPathsOf(status), ...status.untracked].filter((path) => paths.has(path)));
    const settled = [...vsHead].filter((path) => !uncommitted.has(path));
    if (uncommitted.size === 0) {
        return new Set(settled);
    }
    const args = ["diff", "--name-only", "--no-renames", "-z", tip];
    const [separator = "--", whole = ":/", ...except] = UNDERIVED;
    const named = uncommitted.size > NAMED_PATHS ? [whole] : [...uncommitted];
    const differing = await pathSet(main, [...args, separator, ...named, ...except], git);
    return new Set([...settled, ...[...differing].filter((path) => uncommitted.has(path))]);
};

// The same probe in primitives, for callers that hold the paths rather than a registry row (the sync asks this of the
// prefix it is about to drop). `worktree` is the conversation's checkout when one is attached, undefined once retired;
// `tip` is any rev naming its work.
export const presenceOf = async (
    main: string,
    worktree: string | undefined,
    tip: string,
    paths: readonly string[],
    git: GitRunner = defaultGit,
): Promise<MainPresence> => {
    const own = new Set(paths);
    // Not in `tip`: comparisons against it would misread uncommitted work, so mid-write paths stay outstanding.
    // Main's HEAD comes off the same status as its uncommitted paths: read apart, a commit falling between the two left
    // what it took in neither.
    const [midWrite, status] = await Promise.all([worktree === undefined ? NO_PATHS : uncommittedPaths(worktree, git), checkoutStatus(main, git)]);
    const { head } = status;
    // `--no-renames`: the rows this joins onto use rename detection and key by destination path, as these do too. A path
    // the repository derives is never told apart: no land carries it, the tree it lands in writes its own (rederive.ts).
    const vsHead =
        // Against main's history; an unborn main holds nothing, so nothing can be absorbed yet.
        head === undefined
            ? own
            : await readBySha("differing", main, [head, tip], git, () =>
                  pathSet(main, ["diff", "--name-only", "--no-renames", "-z", head, tip, ...UNDERIVED], git),
              );
    // Against main's index and working tree, where a land leaves its content.
    const vsWorktree = await differingOnDisk(main, tip, own, status, vsHead, git);

    const untracked = new Set(status.untracked);
    const blind = [...vsWorktree].filter((path) => own.has(path) && untracked.has(path));
    const materialized = blind.length === 0 ? NO_PATHS : await untrackedMatches(main, tip, blind, git);
    return verdicts(own, { midWrite, vsHead, vsWorktree, materialized });
};

// Decides the three states per path from the four listings above; absorbed implies in-workspace since main history
// holding the content is the strongest signal, surviving a later user edit.
const verdicts = (
    own: ReadonlySet<string>,
    listings: { midWrite: ReadonlySet<string>; vsHead: ReadonlySet<string>; vsWorktree: ReadonlySet<string>; materialized: ReadonlySet<string> },
): MainPresence => {
    const absorbed = new Set<string>();
    const inWorkspace = new Set<string>();
    for (const path of own) {
        if (listings.midWrite.has(path)) {
            continue;
        }
        if (!listings.vsHead.has(path)) {
            absorbed.add(path);
        }
        if (!listings.vsHead.has(path) || !listings.vsWorktree.has(path) || listings.materialized.has(path)) {
            inWorkspace.add(path);
        }
    }
    return { absorbed, inWorkspace };
};

// Reads package layout from the same tree the changes were read from, since the workspace-wide reader only sees /work;
// a retired checkout falls back to the main repo, matching the file diff beside it.
export const agentRepoModules = async (worktrees: AgentWorktrees, entry: IsolatedAgent, repo: string): Promise<WorkspaceModule[]> =>
    readModules((await worktrees.attached(entry.id, repo)) ? worktrees.worktreeDir(entry.id, repo) : worktrees.mainDir(repo));
