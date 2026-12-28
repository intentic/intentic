import { statfs } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import {
    type CheckoutSize,
    STORAGE_CLEANABILITY,
    type StorageCategoryId,
    type StorageCategoryUsage,
    type StorageItem,
    type StorageScan,
} from "@intentic/sandbox-contract/schemas/metrics";
import { BROWSER_LOCK, type CleanCandidate, inFlight, planClean, shelved } from "./clean-plan.js";
import { namedByProgram, type RunningProgram } from "./running-programs.js";
import {
    buildOutputClassification,
    classifyStoragePath,
    insideCheckout,
    locateStoragePath,
    removalOf,
    type StorageClassification,
    type StorageRootKind,
    type StorageRoots,
} from "./storage-catalog.js";
import { abortError, type TreeVisitor, type WalkedFile, type WalkLimits, walkTree } from "./storage-walk.js";

// Sizes the sandbox's volumes by category in one bounded walk. Every file counts toward the item its path names, once
// however many links it has; a cleanable category also works out what a clean would free now, through the plan the
// cleaner itself runs.

// Parts listed per category; the rest are still in its total.
const ITEMS_SHOWN = 8;

interface ItemTally {
    bytes: number;
    freeable: number;
    newestMs: number;
    busy: boolean;
    folder: boolean;
    // A clone a compact clean hands to git: its object store, and whether git already fetches what it lacks from a
    // promisor remote, which a pack's `.promisor` marker says.
    objects: number;
    promisor: boolean;
    // What each folder right below it holds, where the table lets the item be a shelf (storage-catalog.ts SHELF_BYTES).
    readonly runs: Map<string, RunTally>;
}

type RunTally = Pick<ItemTally, "bytes" | "freeable" | "newestMs" | "busy">;

interface CategoryTally {
    bytes: number;
    files: number;
    // A file clean's share, decided file by file as the walk meets them.
    cleanable: number;
    readonly items: Map<string, ItemTally>;
}

interface WalkContext {
    readonly root: StorageRootKind;
    readonly base: string;
    // Set once a folder's whole subtree reads the same, so the files below it skip the table.
    readonly settled?: StorageClassification;
}

export interface ScanOptions {
    readonly roots: StorageRoots;
    // The same volumes as their owner knows them (`/work` rather than the volume it links to), for the listed paths.
    readonly shown: StorageRoots;
    readonly now: () => number;
    readonly budgetMs: number;
    readonly signal: AbortSignal;
    // How hard the walk may go; the walker's own defaults without it.
    readonly pace?: Pick<WalkLimits, "concurrency" | "restMs">;
    readonly programs: () => Promise<readonly RunningProgram[]>;
    // Build output inside conversation checkouts: how a folder is recognised as one, and whether a clean may take it now.
    readonly buildOutputs?: BuildOutputLookup;
    // The sandbox's own Docker as its engine measures it, asked while the walk runs; undefined where this daemon runs none.
    readonly docker?: () => Promise<EngineUsage | undefined>;
}

// What the sandbox's Docker holds, as its engine says (capabilities/handlers/docker-storage.ts): on a local device its
// data root is a mount of its own that no walk reaches. `items` are its biggest parts by name, not by path.
export interface EngineUsage {
    readonly bytes: number;
    readonly cleanableBytes: number;
    readonly items: readonly StorageItem[];
}

export interface BuildOutputLookup {
    readonly detect: (dir: string) => Promise<boolean>;
    readonly reapable: (path: string) => boolean;
}

// What the sandbox itself fills first, so a scan its budget cuts short has at least sized that: the workspace, last, is
// mostly the owner's own files and by far the most of them.
const WALK_ORDER = ["history", "tmp", "volume", "workspace"] as const satisfies readonly StorageRootKind[];

const emptyItem = (): ItemTally => ({ bytes: 0, freeable: 0, newestMs: 0, busy: false, folder: false, objects: 0, promisor: false, runs: new Map() });

const emptyRun = (): RunTally => ({ bytes: 0, freeable: 0, newestMs: 0, busy: false });

const tallyRun = (item: ItemTally, run: string, file: WalkedFile, freeable: number): void => {
    // A file right on the shelf is no run: only the folders beside it are.
    if (run === file.path) {
        return;
    }
    const tally = item.runs.get(run) ?? emptyRun();
    item.runs.set(run, tally);
    tally.bytes += file.size;
    tally.freeable += freeable;
    tally.newestMs = Math.max(tally.newestMs, file.mtimeMs);
    tally.busy ||= inFlight(file.path);
};

// A clone's object store, below its own folder, and a pack's marker that its objects came from a promisor remote.
const OBJECTS = ".git/objects/";
const PROMISOR_MARK = /^\.git\/objects\/pack\/[^/]+\.promisor$/u;

const topItems = (items: ReadonlyMap<string, ItemTally>): StorageCategoryUsage["items"] =>
    [...items]
        .map(([path, item]) => ({ path, bytes: item.bytes }))
        .toSorted((left, right) => right.bytes - left.bytes || left.path.localeCompare(right.path))
        .slice(0, ITEMS_SHOWN);

// What an entry clean would take of the items the walk tallied, by the same plan and the same running programs.
const entryCleanable = (category: StorageCategoryId, items: ReadonlyMap<string, ItemTally>, options: ScanOptions, running: readonly RunningProgram[]) => {
    const now = options.now();
    const candidate = (path: string, folder: boolean, tally: RunTally): CleanCandidate => ({
        path,
        folder,
        bytes: tally.bytes,
        freeable: tally.freeable,
        newestMs: tally.newestMs,
        busy: tally.busy || namedByProgram(running, path),
    });
    const candidates = [...items].flatMap(([path, item]) =>
        item.runs.size > 0 && shelved(item, removalOf(category)?.keepRecentMs ?? 0, now)
            ? [...item.runs].map(([run, tally]) => candidate(run, true, tally))
            : [candidate(path, item.folder, item)],
    );
    return planClean(category, candidates, options.roots, now).targets.reduce((total, target) => total + target.freeable, 0);
};

// Where the owner knows a path to be (`/work`, not the volume it links to), through the root it was walked under.
const shownPath = (options: ScanOptions, path: string): string => {
    const located = locateStoragePath(options.roots, path);
    const base = located === undefined ? undefined : options.shown[located.root];
    return located === undefined || base === undefined ? path : join(base, located.rel);
};

// What the reaper would take now: the build output of checkouts whose conversation has nothing running.
const reapCleanable = (items: ReadonlyMap<string, ItemTally>, options: ScanOptions): number =>
    [...items].reduce((total, [path, item]) => total + (options.buildOutputs?.reapable(path) === true ? item.freeable : 0), 0);

// One file of a clone a compact clean takes, by where it sits below the clone's folder.
const tallyClone = (item: ItemTally, inside: string, freeable: number): void => {
    const rel = inside.split(sep).join("/");
    item.objects += rel.startsWith(OBJECTS) ? freeable : 0;
    item.promisor ||= PROMISOR_MARK.test(rel);
};

// The most compaction could free: the object store of each clone git does not yet fetch from a promisor, by the entry
// plan's rules (busy and recent clones stay). The current files' contents stay with it, so a clean frees less.
const compactCleanable = (category: StorageCategoryId, items: ReadonlyMap<string, ItemTally>, options: ScanOptions, running: readonly RunningProgram[]) =>
    entryCleanable(
        category,
        new Map([...items].map(([path, item]) => [path, { ...item, freeable: item.promisor ? 0 : item.objects }])),
        options,
        running,
    );

const cleanableOf = (category: StorageCategoryId, tally: CategoryTally, options: ScanOptions, running: readonly RunningProgram[]): number | undefined => {
    switch (removalOf(category)?.unit) {
        case "entry":
            return entryCleanable(category, tally.items, options, running);
        case "file":
            return tally.cleanable;
        case "reap":
            return reapCleanable(tally.items, options);
        case "compact":
            return compactCleanable(category, tally.items, options, running);
        // Nothing until the engine says, which replaces this (withEngine): with no engine running there is nothing to prune.
        case "engine":
            return 0;
        default:
            return undefined;
    }
};

// The engine's own figures in the scan. A hosted machine's data root lies on the walked volume, so its bytes and parts
// are counted already and only what a clean frees is the engine's to say; elsewhere the engine says it all. The engine
// names no files, so it counts none.
const withEngine = (categories: readonly StorageCategoryUsage[], engine: EngineUsage | undefined): readonly StorageCategoryUsage[] => {
    if (engine === undefined) {
        return categories;
    }
    const walked = categories.find((category) => category.id === "docker");
    const docker: StorageCategoryUsage =
        walked === undefined
            ? { id: "docker", cleanability: STORAGE_CLEANABILITY.docker, bytes: engine.bytes, files: 0, cleanableBytes: engine.cleanableBytes, items: [...engine.items] }
            : { ...walked, cleanableBytes: engine.cleanableBytes };
    return [...categories.filter((category) => category.id !== "docker"), docker];
};

const usageOf = (category: StorageCategoryId, tally: CategoryTally, options: ScanOptions, running: readonly RunningProgram[]): StorageCategoryUsage => {
    const cleanable = cleanableOf(category, tally, options, running);
    return {
        id: category,
        cleanability: STORAGE_CLEANABILITY[category],
        bytes: tally.bytes,
        files: tally.files,
        ...(cleanable === undefined ? {} : { cleanableBytes: cleanable }),
        items: topItems(tally.items).map((item) => ({ ...item, path: shownPath(options, item.path) })),
    };
};

// Every conversation directory on the history volume, from the tallies the walk already keeps by item: a checkout is a
// `checkouts` item under worktrees/ (its build output carved out of it), an overlay one under overlays/, and its build
// output every `buildOutputs` item below worktrees/<id>/.
const checkoutSizes = (tallies: ReadonlyMap<StorageCategoryId, CategoryTally>, history: string): CheckoutSize[] => {
    const byId = new Map<string, CheckoutSize>();
    const add = (path: string, place: "worktrees" | "overlays", field: "bytes" | "buildOutputBytes" | "overlayBytes", bytes: number): void => {
        const [top, id] = relative(history, path).split(sep);
        if (top !== place || id === undefined || id === "") {
            return;
        }
        const size = byId.get(id) ?? { id, bytes: 0, buildOutputBytes: 0, overlayBytes: 0 };
        byId.set(id, { ...size, [field]: size[field] + bytes });
    };
    for (const [path, item] of tallies.get("checkouts")?.items ?? []) {
        add(path, "worktrees", "bytes", item.bytes);
        add(path, "overlays", "overlayBytes", item.bytes);
    }
    for (const [path, item] of tallies.get("buildOutputs")?.items ?? []) {
        add(path, "worktrees", "buildOutputBytes", item.bytes);
    }
    const total = (size: CheckoutSize): number => size.bytes + size.buildOutputBytes + size.overlayBytes;
    return [...byId.values()].toSorted((left, right) => total(right) - total(left) || left.id.localeCompare(right.id));
};

export const scanStorage = async (options: ScanOptions): Promise<StorageScan> => {
    const { roots, signal } = options;
    const startedAt = options.now();
    const deadline = Date.now() + options.budgetMs;
    const tallies = new Map<StorageCategoryId, CategoryTally>();
    // Inodes already counted: a hard link is the same bytes under a second name.
    const seen = new Set<string>();
    const bases = new Set(Object.values(roots).filter((base): base is string => base !== undefined));

    const classify = (context: WalkContext, path: string): StorageClassification =>
        context.settled ?? classifyStoragePath(context.root, relative(context.base, path));
    const itemOf = (context: WalkContext, classified: StorageClassification): { category: CategoryTally; item: ItemTally; path: string } => {
        const category = tallies.get(classified.category) ?? { bytes: 0, files: 0, cleanable: 0, items: new Map<string, ItemTally>() };
        tallies.set(classified.category, category);
        const path = join(context.base, classified.item);
        const item = category.items.get(path) ?? emptyItem();
        category.items.set(path, item);
        return { category, item, path };
    };
    const count = (context: WalkContext, file: WalkedFile): void => {
        if (file.nlink > 1 && seen.has(file.inode)) {
            return;
        }
        if (file.nlink > 1) {
            seen.add(file.inode);
        }
        const classified = classify(context, file.path);
        const { category, item, path } = itemOf(context, classified);
        const freeable = file.nlink === 1 ? file.size : 0;
        category.bytes += file.size;
        category.files += 1;
        item.bytes += file.size;
        item.freeable += freeable;
        item.newestMs = Math.max(item.newestMs, file.mtimeMs);
        item.busy ||= inFlight(file.path);
        item.folder ||= path !== file.path;
        if (classified.run !== undefined) {
            tallyRun(item, join(context.base, classified.run), file, freeable);
        }
        if (removalOf(classified.category)?.unit === "compact") {
            tallyClone(item, relative(path, file.path), freeable);
        }
        if (removalOf(classified.category)?.unit === "file") {
            const candidate = { path: file.path, folder: false, bytes: file.size, freeable, newestMs: file.mtimeMs, busy: inFlight(file.path) };
            category.cleanable += planClean(classified.category, [candidate], roots, startedAt).targets.length === 1 ? freeable : 0;
        }
    };
    const visitor: TreeVisitor<WalkContext> = {
        folder: async (path, parent) => {
            // Another root nested inside this one is walked as itself, never twice.
            if (bases.has(path)) {
                return "skip";
            }
            const rel = relative(parent.base, path).split(sep).join("/");
            // A build tool's output inside a checkout is carved out of it, by its folder rather than any path rule.
            const inCheckout = parent.settled === undefined || parent.settled.category === "checkouts";
            if (inCheckout && options.buildOutputs !== undefined && insideCheckout(parent.root, rel) && (await options.buildOutputs.detect(path))) {
                return { ...parent, settled: buildOutputClassification(rel) };
            }
            if (parent.settled !== undefined) {
                return parent;
            }
            const classified = classifyStoragePath(parent.root, rel);
            return classified.settled ? { ...parent, settled: classified } : parent;
        },
        file: (file, context) => count(context, file),
        link: (path, context) => {
            if (basename(path) === BROWSER_LOCK) {
                itemOf(context, classify(context, path)).item.busy = true;
            }
        },
    };

    // Asked alongside the walk: sizing its volumes takes the engine about as long as the walk takes the disk.
    // an engine that will not answer is one this scan has nothing to say about, as when none runs
    const engine = options.docker?.().catch(() => undefined);
    let unreadable = 0;
    let complete = true;
    for (const root of WALK_ORDER) {
        const base = roots[root];
        if (base === undefined) {
            continue;
        }
        const outcome = await walkTree(base, { root, base }, visitor, { signal, deadline, ...options.pace });
        unreadable += outcome.unreadable;
        complete &&= outcome.complete;
    }

    const categories = await categoriesOf(tallies, options, await engine);
    const volume = await statfs(roots.workspace).catch(() => undefined);
    return {
        startedAt,
        finishedAt: options.now(),
        outcome: complete ? "complete" : "partial",
        ...(volume === undefined ? {} : { disk: { usedBytes: (volume.blocks - volume.bfree) * volume.bsize, totalBytes: volume.blocks * volume.bsize } }),
        categories,
        checkouts: checkoutSizes(tallies, roots.history),
        unreadable,
    };
};

// Every category the walk met a file of, and the engine's, largest first.
const categoriesOf = async (
    tallies: ReadonlyMap<StorageCategoryId, CategoryTally>,
    options: ScanOptions,
    engine: EngineUsage | undefined,
): Promise<StorageCategoryUsage[]> => {
    const running = await options.programs();
    // Cancelled while the process table or the engine was read: nothing below may land as the new result.
    if (options.signal.aborted) {
        throw abortError();
    }
    // A lock alone opens a tally; a category is listed only once it holds a file.
    const walked = [...tallies].filter(([, tally]) => tally.files > 0).map(([category, tally]) => usageOf(category, tally, options, running));
    return withEngine(walked, engine).toSorted((left, right) => right.bytes - left.bytes);
};
