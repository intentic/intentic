import { join } from "node:path";
import type { GitRunner } from "@intentic/base/git";
import type { LandConflict, LandConflictReason } from "@intentic/sandbox-contract/schemas/agents";
import { parseNameStatusZ, parseNumstatZ, parseStatusV2 } from "../../../git/changes/changes-porcelain.js";
import { ignoredByRepo } from "../../../git/paths/ignored-paths.js";
import { UNDERIVED } from "../rederive.js";
import { applies, changesByPath, changesNamedIn, type DeltaChange, deltaChangeOf, refusal } from "./apply-refusal.js";
import { writeChangesPatch } from "./land-patch.js";

// Beyond this, a refusal is a workspace-sized decision. Thousands of per-file git probes would hold the repo lock
// for minutes; keep the paths (and therefore their count) in the existing conflict contract for the user to clear.
const MAX_REFUSED_FILES = 3_000;

// A delta's changes split by what main makes of each: `clean` is what a land would carry, `blocked` is a genuine
// conflict. Already-in-main changes are in neither.
export interface DeltaReport {
    readonly blocked: { path: string; reason: LandConflictReason }[];
    readonly clean: DeltaChange[];
    // Every refused change was a new file main ignores: nothing of it is the person's to resolve (GitHub issue #76).
    readonly ignoredOnly?: true;
}

// Every path main's own tree has something uncommitted on, a rename's source leg included: a staged copy is as much at
// risk as an unstaged one. One status read; no line counts, which changedFiles would spend a read per untracked file on.
// `--no-optional-locks`: the standings probe calls this outside the repo lock, where writing index.lock would race a land.
export const dirtyPaths = async (main: string, git: GitRunner): Promise<ReadonlySet<string>> => {
    const { stdout } = await git(main, ["--no-optional-locks", "status", "--porcelain=v2", "-z", "--branch", "-uall", "--find-renames"]);
    const status = parseStatusV2(stdout);
    const dirty = new Set<string>(status.untracked);
    for (const change of [...status.conflicted, ...status.staged, ...status.unstaged]) {
        dirty.add(change.path);
        if (change.from !== undefined) {
            dirty.add(change.from);
        }
    }
    return dirty;
};

// Whether something uncommitted sits at a path, or under it where the path is a folder in the tree: an untracked folder
// where the work puts a symlink is named in the status by its files, never by itself.
export const uncommittedAt = (dirty: ReadonlySet<string>, path: string): boolean =>
    dirty.has(path) || [...dirty].some((named) => named.startsWith(`${path}/`));

/**
 * Whose clash a write the tree did not take is. `workspace` only where the tree does hold something uncommitted there,
 * the one premise the standing probe reads again (standing.ts refusalOf): said of every such path, a branch that dropped a
 * nested repository still standing in the tree was refused as the owner's edits, which the probe then found nowhere and
 * cleared, so the card offered Land now again and every press ended the same way (2026-12-22). Anything else is
 * `diverged`, its conversation's to resolve.
 */
export const unwrittenReasons = async (main: string, changes: readonly { readonly path: string }[], git: GitRunner): Promise<DeltaReport["blocked"]> => {
    const dirty = await dirtyPaths(main, git);
    return changes.map(({ path }) => ({ path, reason: uncommittedAt(dirty, path) ? "workspace" : "diverged" }));
};

// The refusal names every file patch that failed, so the blocked set costs one read rather than a probe per change; a
// second, reversed check over that set alone drops content that reached main by another road. Two git runs for a delta
// of any size, where probing each change cost three per change.
export const classifyDelta = async (
    main: string,
    from: string,
    tip: string,
    patchDir: string,
    repo: string,
    // What the whole patch's forward check said.
    refused: string,
    git: GitRunner,
): Promise<DeltaReport> => {
    const rows = parseNameStatusZ((await git(main, ["diff", "--name-status", "-z", "-M", from, tip, ...UNDERIVED])).stdout);
    const changes = rows.map(deltaChangeOf);
    // Numstat, not a patch string search: a binary file has both counts omitted, keyed on the destination path.
    const stats = parseNumstatZ((await git(main, ["diff", "--numstat", "-z", "-M", from, tip, ...UNDERIVED])).stdout);
    const isBinary = (path: string): boolean => {
        const counts = stats.get(path);
        return counts !== undefined && counts.additions === undefined && counts.deletions === undefined;
    };
    const mainDirty = await dirtyPaths(main, git);
    // Binary checked first: it outranks the other reasons, since no three-way merge of it exists.
    const reasonOf = (change: DeltaChange): LandConflictReason =>
        isBinary(change.path) ? "binary" : change.paths.some((path) => mainDirty.has(path)) ? "workspace" : "diverged";
    const named = changesNamedIn(refused, changesByPath(changes));
    const refusedRaw = named.size === 0 ? changes : [...named];
    // Refused newly-added files that `main` ignores (and does not track) are not conflicts to resolve — e.g. build
    // output captured on a branch while its ignore file was absent, colliding with main's own ignored build folder.
    // Dropped before the MAX_REFUSED_FILES ceiling so thousands of ignored build files never pin a card to "resolve".
    const refusedAdded = refusedRaw.filter((change) => change.added === true).map((change) => change.path);
    const ignored = refusedAdded.length === 0 ? new Set<string>() : await ignoredByRepo(main, refusedAdded, git);
    const refusedChanges = ignored.size === 0 ? refusedRaw : refusedRaw.filter((change) => !(change.added === true && ignored.has(change.path)));
    if (refusedChanges.length === 0) {
        return { blocked: [], clean: named.size === 0 ? [] : changes.filter((change) => !named.has(change)), ignoredOnly: true };
    }
    if (refusedChanges.length > MAX_REFUSED_FILES) {
        const blocked = refusedChanges.map((change) => ({ path: change.path, reason: reasonOf(change) }));
        return { blocked, clean: named.size === 0 ? [] : changes.filter((change) => !named.has(change)) };
    }
    // A wording this reader could not place: each change probed alone, the road the named set otherwise makes unnecessary.
    if (named.size === 0) {
        return probeEach(main, from, tip, patchDir, repo, refusedChanges, reasonOf, git);
    }
    const refusedSet = new Set(refusedChanges);
    const probePath = join(patchDir, `${encodeURIComponent(repo)}.refused.patch`);
    const still =
        (await writeChangesPatch(main, probePath, from, tip, refusedChanges, git)) === 0
            ? new Set<DeltaChange>()
            : await stillRefused(main, probePath, refusedSet, git);
    return {
        blocked: changes.filter((change) => still.has(change)).map((change) => ({ path: change.path, reason: reasonOf(change) })),
        clean: changes.filter((change) => !named.has(change)),
    };
};

// Of the refused changes, those main does not already hold: the reversed check names what would not un-apply. A refusal
// it cannot place keeps every one, since a change dropped here would land as clean and fail the write.
const stillRefused = async (main: string, probePath: string, named: ReadonlySet<DeltaChange>, git: GitRunner): Promise<ReadonlySet<DeltaChange>> => {
    const reversed = await refusal(main, probePath, "reverse", git);
    if (reversed === undefined) {
        return new Set();
    }
    const placed = changesNamedIn(reversed, changesByPath([...named]));
    return placed.size === 0 ? named : placed;
};

// Each change re-probed alone, over its whole path set so rename pairing stays correct; up to three git runs per change.
const probeEach = async (
    main: string,
    from: string,
    tip: string,
    patchDir: string,
    repo: string,
    changes: readonly DeltaChange[],
    reasonOf: (change: DeltaChange) => LandConflictReason,
    git: GitRunner,
): Promise<DeltaReport> => {
    const blocked: { path: string; reason: LandConflictReason }[] = [];
    const clean: DeltaChange[] = [];
    for (const [index, change] of changes.entries()) {
        const probePath = join(patchDir, `${encodeURIComponent(repo)}.probe.${index}.patch`);
        if ((await writeChangesPatch(main, probePath, from, tip, [change], git)) === 0 || (await applies(main, probePath, "forward", git))) {
            clean.push(change);
            continue;
        }
        if (await applies(main, probePath, "reverse", git)) {
            // Already in the main tree: not clean, not a conflict, simply drops out with nothing to report.
            continue;
        }
        blocked.push({ path: change.path, reason: reasonOf(change) });
    }
    return { blocked, clean };
};

/**
 * A refusal as it reads where the work was headed. `workspace` means the person's own uncommitted edits, which only they
 * can clear, and in the main tree a dirty path is exactly that. A child's land goes into its parent agent's checkout
 * instead (land-target.ts), whose uncommitted edits are the parent's work: the child's catch-up commits them and rebases
 * onto them (sync.ts syncOntoParent), so for the child they are content that moved under it, `diverged`, its own to
 * resolve. Called `workspace` there, the standing probe re-read them against the owner's main tree, which never holds
 * them, called the refusal cleared and offered Land now, and every press met the same clash with no Resolve on the card
 * (2026-12-07).
 */
export const refusalInto = (conflicts: readonly LandConflict[], into: string | undefined): LandConflict[] =>
    into === undefined
        ? [...conflicts]
        : conflicts.map((conflict) => ({
              ...conflict,
              paths: conflict.paths.map((blocked) => (blocked.reason === "workspace" ? { ...blocked, reason: "diverged" as const } : blocked)),
          }));
