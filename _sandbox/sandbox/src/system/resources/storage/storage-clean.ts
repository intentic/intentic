import { lstat, readdir, realpath, rm, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { errnoCode } from "@intentic/base/errors";
import type { StorageCategoryId, StorageCleanResult } from "@intentic/sandbox-contract/schemas/metrics";
import { BROWSER_LOCK, type CleanCandidate, inFlight, planClean, shelved } from "./clean-plan.js";
import { namedByProgram, pnpmRunning, type RunningProgram } from "./running-programs.js";
import { categoryFolders, classifyStoragePath, locateStoragePath, removalOf, type StorageRoots } from "./storage-catalog.js";
import { heldBytes, walkTree, type WalkedFile } from "./storage-walk.js";

// Removes what one category holds. Its candidates are read fresh from disk, the plan decides, and each path is asked of
// the table once more right before it goes; a link is never followed, a category's own folder never removed, and
// nothing outside the sandbox's volumes is ever reached.

export interface CleanDeps {
    readonly roots: StorageRoots;
    readonly now: () => number;
    readonly programs: () => Promise<readonly RunningProgram[]>;
    // Every workspace path in the artifacts folder a conversation's messages name (sessions/record/named-artifacts.ts), asked for
    // only by a clean nobody pressed for (expireCategory), and only once something is due to go. Absent, nothing is named.
    readonly named?: () => Promise<ReadonlySet<string>>;
    // Hands a store to its own tool's prune; resolves whether that ran.
    readonly prune: (storeDir: string) => Promise<boolean>;
    // Removes the build output of every checkout whose conversation has nothing running; absent where no reaper runs.
    readonly reapBuildOutputs?: () => Promise<{ readonly removed: number; readonly failed: number }>;
    // The history volume's free bytes, read before and after a reap: its folders are not listed, so the disk says what went.
    readonly freeBytes?: () => Promise<number>;
    // How a clone is made to drop what its remote holds (reference-shelf/reference-clones.ts); absent, every clone stays.
    readonly compact?: CloneCompaction;
    // The sandbox's Docker handed whole to its engine's prunes (capabilities/handlers/docker-storage.ts); absent where
    // this daemon runs no engine.
    readonly docker?: () => Promise<Omit<StorageCleanResult, "category">>;
}

export interface CloneCompaction {
    // Whether the clone still holds anything git could drop: a listing of its packs, asked before the clone is measured,
    // which reads every file in it.
    readonly due: (dir: string) => Promise<boolean>;
    readonly run: (dir: string) => Promise<"compacted" | "whole" | "failed">;
}

type Measured = Omit<CleanCandidate, "path">;

// Items measured at once, each a walk with folders of its own in flight (storage-walk.ts): a category of hundreds would
// otherwise queue thousands of reads ahead of everything else the daemon asks of the disk.
const MEASURED_AT_ONCE = 4;

// A category folder's absolute path, without the trailing slash its rule keeps.
const folderPath = (roots: StorageRoots, root: keyof StorageRoots, prefix: string): string | undefined => {
    const base = roots[root];
    return base === undefined ? undefined : join(base, prefix.replace(/\/$/, ""));
};

const belongsTo = (category: StorageCategoryId, roots: StorageRoots, path: string): { readonly category: boolean; readonly unit: boolean } => {
    const located = locateStoragePath(roots, path);
    const classified = located === undefined ? undefined : classifyStoragePath(located.root, located.rel);
    return { category: classified?.category === category, unit: classified?.category === category && classified.unit };
};

// One entry as the disk has it now: a file by its own stats, a folder by everything below it.
const measure = async (path: string): Promise<Measured | undefined> => {
    const stats = await lstat(path).catch(() => undefined);
    if (stats === undefined) {
        return undefined;
    }
    if (!stats.isDirectory()) {
        const size = stats.isFile() ? heldBytes(stats) : 0;
        return { folder: false, bytes: size, freeable: stats.nlink === 1 ? size : 0, newestMs: stats.mtimeMs, busy: inFlight(path) };
    }
    const tally = { folder: true, bytes: 0, freeable: 0, newestMs: 0, files: 0, busy: false };
    const walked = await walkTree(path, undefined, {
        folder: () => undefined,
        file: (file) => {
            tally.bytes += file.size;
            tally.freeable += file.nlink === 1 ? file.size : 0;
            tally.newestMs = Math.max(tally.newestMs, file.mtimeMs);
            tally.files += 1;
            tally.busy ||= inFlight(file.path);
        },
        link: (link) => {
            tally.busy ||= basename(link) === BROWSER_LOCK;
        },
    });
    // Aged by what it holds, as the scan ages it; a folder with nothing in it yet by its own clock, since it was made
    // for something about to be written.
    return {
        folder: true,
        bytes: tally.bytes,
        freeable: tally.freeable,
        newestMs: tally.files === 0 ? stats.mtimeMs : tally.newestMs,
        // A part the walk could not read may hold the fresh file or the lock that would have kept it.
        busy: tally.busy || walked.unreadable > 0,
    };
};

// Every path exactly one item deep below the category's folders, as the table reads it now; links are never entered.
const itemPaths = async (category: StorageCategoryId, roots: StorageRoots): Promise<string[]> => {
    const found = new Set<string>();
    for (const rule of categoryFolders(category)) {
        const folder = folderPath(roots, rule.root, rule.prefix);
        let level = folder === undefined || (await lstat(folder).catch(() => undefined))?.isDirectory() !== true ? [] : [folder];
        for (let depth = 0; depth < rule.depth; depth += 1) {
            const listed = await Promise.all(
                level.map(async (dir) =>
                    (await readdir(dir, { withFileTypes: true }).catch(() => []))
                        .filter((entry) => depth + 1 === rule.depth || entry.isDirectory())
                        .map((entry) => join(dir, entry.name)),
                ),
            );
            level = listed.flat();
        }
        for (const path of level.filter((candidate) => belongsTo(category, roots, candidate).unit)) {
            found.add(path);
        }
    }
    return [...found];
};

// The runs on a shelf: the folders right below it, where the table lets its items be one; none elsewhere.
const runPaths = async (category: StorageCategoryId, roots: StorageRoots, shelf: string): Promise<string[]> => {
    const located = locateStoragePath(roots, shelf);
    // a shelf gone or unreadable has no runs to take; the clean takes it whole or not at all then
    const entries = await readdir(shelf, { withFileTypes: true }).catch(() => []);
    return located === undefined
        ? []
        : entries
              .filter((entry) => entry.isDirectory())
              .filter((entry) => {
                  const rel = `${located.rel}/${entry.name}`;
                  const classified = classifyStoragePath(located.root, rel);
                  return classified.category === category && classified.run === rel;
              })
              .map((entry) => join(shelf, entry.name));
};

// Every item as the disk has it now, a shelf too young for `olderThanMs` replaced by its runs (clean-plan.ts shelved), each
// of which answers for its own age and for what runs in it.
const itemCandidates = async (
    category: StorageCategoryId,
    paths: readonly string[],
    deps: CleanDeps,
    running: readonly RunningProgram[],
    olderThanMs = removalOf(category)?.keepRecentMs ?? 0,
): Promise<CleanCandidate[]> => {
    const storeBusy = removalOf(category)?.unit === "prune" && pnpmRunning(running);
    const measureAll = async (listed: readonly string[]): Promise<CleanCandidate[]> => {
        const measured = new Map<string, Measured>();
        await mapPool(listed, MEASURED_AT_ONCE, async (path) => {
            const facts = await measure(path);
            if (facts !== undefined) {
                measured.set(path, facts);
            }
        });
        return listed.flatMap((path) => {
            const facts = measured.get(path);
            return facts === undefined ? [] : [{ ...facts, path, busy: facts.busy || storeBusy || namedByProgram(running, path) }];
        });
    };
    const found: CleanCandidate[] = [];
    for (const item of await measureAll(paths)) {
        const runs = shelved(item, olderThanMs, deps.now()) ? await runPaths(category, deps.roots, item.path) : [];
        found.push(...(runs.length === 0 ? [item] : await measureAll(runs)));
    }
    return found;
};

// Every file of the category below its folders; a folder another category claims is not entered.
const fileCandidates = async (category: StorageCategoryId, roots: StorageRoots): Promise<CleanCandidate[]> => {
    const found: CleanCandidate[] = [];
    for (const rule of categoryFolders(category)) {
        const folder = folderPath(roots, rule.root, rule.prefix);
        if (folder === undefined) {
            continue;
        }
        await walkTree(folder, undefined, {
            folder: (path) => (belongsTo(category, roots, path).category ? undefined : "skip"),
            file: (file) =>
                found.push({
                    path: file.path,
                    folder: false,
                    bytes: file.size,
                    freeable: file.nlink === 1 ? file.size : 0,
                    newestMs: file.mtimeMs,
                    busy: inFlight(file.path),
                }),
        });
    }
    return found;
};

// The table's answer again, at the moment of removal, and a parent with no link in it: a folder swapped for a link
// since the listing would otherwise lead the removal somewhere else.
const stillRemovable = async (category: StorageCategoryId, target: CleanCandidate, deps: CleanDeps): Promise<boolean> => {
    if (planClean(category, [target], deps.roots, deps.now()).targets.length !== 1) {
        return false;
    }
    const parent = dirname(target.path);
    return (await realpath(parent).catch(() => undefined)) === parent;
};

// Folders the removals emptied, deepest first, stopping at the category's own folders, which writers expect to find.
const pruneEmptied = async (removed: readonly string[], keep: ReadonlySet<string>): Promise<void> => {
    const emptied = new Set<string>();
    for (const path of removed) {
        for (let dir = dirname(path); !keep.has(dir) && dir !== dirname(dir); dir = dirname(dir)) {
            emptied.add(dir);
        }
    }
    for (const dir of [...emptied].toSorted((left, right) => right.length - left.length)) {
        await rmdir(dir).catch(() => undefined);
    }
};

const pruneStores = async (targets: readonly CleanCandidate[], deps: CleanDeps, result: StorageCleanResult): Promise<StorageCleanResult> => {
    let { freedBytes, removed, failed } = result;
    for (const target of targets) {
        if (!(await stillRemovable(result.category, target, deps))) {
            continue;
        }
        const ran = await deps.prune(target.path);
        const after = await measure(target.path);
        freedBytes += Math.max(0, target.freeable - (after?.freeable ?? 0));
        removed += ran ? 1 : 0;
        failed += ran ? 0 : 1;
    }
    return { ...result, freedBytes, removed, failed };
};

// Removes each target the table still gives this category, a link as a link; one that vanished meanwhile is no one's.
const removeTargets = async (
    targets: readonly CleanCandidate[],
    deps: CleanDeps,
    result: StorageCleanResult,
): Promise<{ readonly result: StorageCleanResult; readonly gone: readonly string[] }> => {
    let { freedBytes, removed, kept, failed } = result;
    const gone: string[] = [];
    for (const target of targets) {
        if (!(await stillRemovable(result.category, target, deps))) {
            kept += 1;
            continue;
        }
        const outcome = await rm(target.path, { recursive: target.folder, force: false }).then(
            () => "removed" as const,
            (error: unknown) => (errnoCode(error) === "ENOENT" ? ("vanished" as const) : ("failed" as const)),
        );
        freedBytes += outcome === "removed" ? target.freeable : 0;
        removed += outcome === "removed" ? 1 : 0;
        failed += outcome === "failed" ? 1 : 0;
        gone.push(...(outcome === "removed" ? [target.path] : []));
    }
    return { result: { ...result, freedBytes, removed, kept, failed }, gone };
};

// Each clone the plan gives to git, measured again after: what compaction dropped is what the clone no longer holds. One
// with nothing left to drop is kept unmeasured; most of a shelf is that, whichever day it is looked at.
const compactClones = async (category: StorageCategoryId, deps: CleanDeps): Promise<StorageCleanResult> => {
    const { compact } = deps;
    const clones = await itemPaths(category, deps.roots);
    if (compact === undefined) {
        return { category, freedBytes: 0, removed: 0, kept: clones.length, failed: 0 };
    }
    const due: string[] = [];
    for (const clone of clones) {
        if (await compact.due(clone)) {
            due.push(clone);
        }
    }
    const plan = planClean(category, await itemCandidates(category, due, deps, await deps.programs()), deps.roots, deps.now());
    let freedBytes = 0;
    let removed = 0;
    let kept = clones.length - due.length + plan.kept.length;
    let failed = 0;
    for (const target of plan.targets) {
        const outcome = (await stillRemovable(category, target, deps)) ? await compact.run(target.path) : "whole";
        if (outcome === "compacted") {
            freedBytes += Math.max(0, target.freeable - ((await measure(target.path))?.freeable ?? 0));
        }
        removed += outcome === "compacted" ? 1 : 0;
        kept += outcome === "whole" ? 1 : 0;
        failed += outcome === "failed" ? 1 : 0;
    }
    return { category, freedBytes, removed, kept, failed };
};

const reapOutputs = async (category: StorageCategoryId, deps: CleanDeps): Promise<StorageCleanResult> => {
    const freeBytes = deps.freeBytes ?? (() => Promise.resolve(0));
    const before = await freeBytes();
    const reaped = (await deps.reapBuildOutputs?.()) ?? { removed: 0, failed: 0 };
    const after = await freeBytes();
    return { category, freedBytes: Math.max(0, after - before), removed: reaped.removed, kept: 0, failed: reaped.failed };
};

// Under this, an entry a message names stays whole: a report goes with its pictures, a page with its script. A bigger one
// is a working folder (frame dumps, captures by the thousand) whose named files alone are what a reader can ask for.
export const NAMED_WHOLE_BYTES = 256 * 1024 * 1024;

// The paths of `named` that are the target or lie in it, absolute.
const namedWithin = (target: CleanCandidate, named: ReadonlySet<string>, workspace: string): readonly string[] =>
    [...named].map((path) => join(workspace, path)).filter((path) => path === target.path || path.startsWith(`${target.path}/`));

// Takes everything out of one entry but the files its conversations name, and whatever changed since it was measured.
const trimTarget = async (target: CleanCandidate, spare: ReadonlySet<string>, deps: CleanDeps, result: StorageCleanResult): Promise<StorageCleanResult> => {
    if (!(await stillRemovable(result.category, target, deps))) {
        return { ...result, kept: result.kept + 1 };
    }
    const due: WalkedFile[] = [];
    await walkTree(target.path, undefined, {
        folder: () => undefined,
        file: (file) => void (spare.has(file.path) || file.mtimeMs > target.newestMs || due.push(file)),
    });
    let { freedBytes, failed } = result;
    const gone: string[] = [];
    for (const file of due) {
        try {
            await rm(file.path);
            gone.push(file.path);
            freedBytes += file.nlink === 1 ? file.size : 0;
        } catch (error) {
            failed += errnoCode(error) === "ENOENT" ? 0 : 1;
        }
    }
    await pruneEmptied(gone, new Set([dirname(target.path)]));
    return { ...result, freedBytes, failed, removed: result.removed + (gone.length > 0 ? 1 : 0), kept: result.kept + (gone.length > 0 ? 0 : 1) };
};

// OLD ENTRIES FIRST, ONLY UNTIL THERE IS ROOM (2026-11-12). What the disk-pressure watch takes of a category it may
// clean unasked: only entries untouched for `olderThanMs`, oldest first, each asked of the plan again as a person's clean
// would be, and none once `enough` says the disk has room again. On shinobi, 56 GB of artifacts (37 GB of motion-capture
// frame dumps, 3-11 days old) sat beside a disk the watch could only free checkouts' build output from.
//
// WHAT A MESSAGE NAMES STAYS (2026-12-23). Age alone took reports their conversations still linked: every dead link found
// in this sandbox's chats that week named a file this had removed. An entry named there is left (NAMED_WHOLE_BYTES), or
// loses everything but the files named; a person's own clean (cleanCategory) still takes the lot, as its confirm says.
export const expireCategory = async (
    category: StorageCategoryId,
    deps: CleanDeps,
    olderThanMs: number,
    enough: () => Promise<boolean>,
): Promise<StorageCleanResult> => {
    const empty: StorageCleanResult = { category, freedBytes: 0, removed: 0, kept: 0, failed: 0 };
    if (removalOf(category)?.unit !== "entry") {
        return empty;
    }
    const plan = planClean(category, await itemCandidates(category, await itemPaths(category, deps.roots), deps, await deps.programs(), olderThanMs), deps.roots, deps.now());
    const cutoff = deps.now() - olderThanMs;
    const due = plan.targets.filter((target) => target.newestMs <= cutoff).toSorted((left, right) => left.newestMs - right.newestMs);
    let result: StorageCleanResult = { ...empty, kept: plan.kept.length + plan.targets.length - due.length };
    const named = due.length === 0 ? new Set<string>() : ((await deps.named?.()) ?? new Set<string>());
    for (const [index, target] of due.entries()) {
        if (await enough()) {
            return { ...result, kept: result.kept + due.length - index };
        }
        const within = namedWithin(target, named, deps.roots.workspace);
        if (within.length === 0) {
            ({ result } = await removeTargets([target], deps, result));
        } else if (!target.folder || target.bytes < NAMED_WHOLE_BYTES) {
            result = { ...result, kept: result.kept + 1 };
        } else {
            result = await trimTarget(target, new Set(within), deps, result);
        }
    }
    return result;
};

export const cleanCategory = async (category: StorageCategoryId, deps: CleanDeps): Promise<StorageCleanResult> => {
    const removal = removalOf(category)?.unit;
    if (removal === "reap") {
        return reapOutputs(category, deps);
    }
    if (removal === "engine") {
        return { category, ...((await deps.docker?.()) ?? { freedBytes: 0, removed: 0, kept: 0, failed: 0 }) };
    }
    if (removal === "compact") {
        return compactClones(category, deps);
    }
    const running = await deps.programs();
    const candidates =
        removal === "file" ? await fileCandidates(category, deps.roots) : await itemCandidates(category, await itemPaths(category, deps.roots), deps, running);
    const plan = planClean(category, candidates, deps.roots, deps.now());
    const planned: StorageCleanResult = { category, freedBytes: 0, removed: 0, kept: plan.kept.length, failed: 0 };
    if (removal === "prune") {
        return pruneStores(plan.targets, deps, planned);
    }
    const { result, gone } = await removeTargets(plan.targets, deps, planned);
    if (removal === "file") {
        const folders = categoryFolders(category).map((rule) => folderPath(deps.roots, rule.root, rule.prefix));
        await pruneEmptied(gone, new Set(folders.filter((folder): folder is string => folder !== undefined)));
    }
    return result;
};
