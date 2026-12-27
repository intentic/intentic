import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, lchown, link, lstat, mkdir, readdir, readFile, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { errnoCode } from "@intentic/base/errors";
import type { AppStateTrigger } from "@intentic/sandbox-contract/schemas/app-state";
import type { AppStateRootSpec } from "./app-state-roots.js";
import { entryKey, readEntry, sameEntry, type TreeEntry, walkRoot } from "./app-state-tree.js";
import { planRestore, type RestorePlan } from "./restore-plan.js";
import { planSnapshot, type SnapshotStep, type StoredEntry } from "./snapshot-plan.js";

/* THE STORE, on the history volume (`app-state/` there): `snapshots/<id>/manifest.json` says what each snapshot holds, and
 * `objects/` the copies of its files, each named by every snapshot that holds the file as it was then. A copy is made in
 * place before the manifest that names it, and a manifest is written under `incoming/<id>/` and renamed into place whole,
 * so a snapshot that is listed has everything it names; copies no manifest names are what a crash left, and the first
 * read clears them. A snapshot goes manifest first, then the copies no other one names. The history volume, rather than
 * beside each root, since nothing the workspace syncs or exports sees it.
 * Snapshots taken before 2026-12-22 (version 1) hold their files in a tree of their own, `snapshots/<id>/tree/<root>/…`,
 * hard-linked from one to the next; they are read and restored as they are until retention lets them go, and the first
 * snapshot after them links each file it still needs into `objects/`. */

export interface SnapshotMeta {
    readonly id: string;
    readonly takenAt: number;
    readonly trigger: AppStateTrigger;
    readonly conversationId?: string;
    readonly note?: string;
}

export interface SnapshotManifest extends SnapshotMeta {
    readonly version: 1 | 2;
    readonly roots: readonly { readonly id: string; readonly path: string }[];
    readonly entries: readonly StoredEntry[];
    // Bytes copied, the files another snapshot already held left out.
    readonly wrote: number;
    // `<root>/<path>` of files that changed on every try while they were copied.
    readonly unsettled: readonly string[];
}

// Files copied at once: enough to keep a disk busy, few enough to leave the turn's own start room.
const COPY_CONCURRENCY = 16;
// Tries at a copy that holds still: a file written to while it is copied is copied again.
const COPY_TRIES = 3;

const snapshotsDir = (store: string): string => join(store, "snapshots");
const objectsDir = (store: string): string => join(store, "objects");
// Where the copy of a file that snapshot `id` holds is.
const copyOf = (store: string, id: string, entry: StoredEntry): string =>
    entry.object === undefined ? join(snapshotsDir(store), id, "tree", entry.root, entry.path) : join(objectsDir(store), entry.object);

// Sortable by time, unique within the millisecond.
export const snapshotId = (takenAt: number): string =>
    `${new Date(takenAt).toISOString().replace(/[-:]/gu, "").replace(/\.\d+Z$/u, "Z")}-${randomBytes(2).toString("hex")}`;

const runningAsRoot = (): boolean => process.getuid?.() === 0;

// Owner, mode and time as the entry says; owner only where the daemon may set it.
const settleAttributes = async (path: string, entry: TreeEntry): Promise<void> => {
    if (runningAsRoot()) {
        await lchown(path, entry.uid, entry.gid);
    }
    if (entry.kind !== "symlink") {
        await chmod(path, entry.mode);
    }
    if (entry.kind === "file") {
        await utimes(path, entry.mtimeMs / 1000, entry.mtimeMs / 1000);
    }
};

interface Copied {
    readonly entry: TreeEntry;
    readonly settled: boolean;
}

// Copies a live file in, again while it moves under the copy. Undefined when it is gone.
const copyIn = async (spec: AppStateRootSpec, entry: TreeEntry, to: string): Promise<Copied | undefined> => {
    let current = entry;
    for (let attempt = 0; attempt < COPY_TRIES; attempt += 1) {
        try {
            await copyFile(join(spec.path, entry.path), to, constants.COPYFILE_FICLONE);
        } catch (error) {
            if (errnoCode(error) === "ENOENT") {
                return undefined;
            }
            throw error;
        }
        const after = await readEntry(spec.id, spec.path, entry.path);
        if (after === undefined) {
            return undefined;
        }
        if (sameEntry(after, current)) {
            return { entry: current, settled: true };
        }
        current = after;
    }
    return { entry: current, settled: false };
};

interface Built {
    readonly stored: StoredEntry;
    readonly wrote: number;
    readonly unsettled: boolean;
}

// What one capture builds its files with.
interface Building {
    readonly store: string;
    readonly specs: ReadonlyMap<string, AppStateRootSpec>;
    // The snapshot a `reuse` step's copy belongs to.
    readonly previous: string | undefined;
    // The copies on disk as the capture began: one a manifest names but somebody removed is made again.
    readonly standing: ReadonlySet<string>;
    // A name for a copy of this capture's own.
    readonly newObject: () => string;
}

// The previous snapshot's copy, named again; undefined when it is not there to name.
const reused = async ({ store, previous, standing, newObject }: Building, from: StoredEntry): Promise<StoredEntry | undefined> => {
    if (from.object !== undefined) {
        return standing.has(from.object) ? from : undefined;
    }
    // From a version 1 snapshot's own tree, once: the copy outlives that tree under a name of its own.
    if (previous === undefined) {
        return undefined;
    }
    const object = newObject();
    try {
        await link(copyOf(store, previous, from), join(objectsDir(store), object));
        return { ...from, object };
        // a copy that cannot be linked is read from the live file instead, which has not changed.
    } catch {
        return undefined;
    }
};

const buildFile = async (building: Building, step: SnapshotStep): Promise<Built | undefined> => {
    const { entry, from } = step;
    if (step.action === "note") {
        return { stored: from ?? { ...entry, ino: 0 }, wrote: 0, unsettled: false };
    }
    const again = step.action === "reuse" && from !== undefined ? await reused(building, from) : undefined;
    if (again !== undefined) {
        return { stored: again, wrote: 0, unsettled: false };
    }
    const object = building.newObject();
    const to = join(objectsDir(building.store), object);
    const spec = building.specs.get(entry.root);
    const copied = spec === undefined ? undefined : await copyIn(spec, entry, to);
    if (copied === undefined) {
        return undefined;
    }
    const { ino } = await lstat(to);
    // A copy that never held still is recorded as changed, so the next snapshot copies the file again.
    const recorded = copied.settled ? copied.entry : { ...copied.entry, mtimeMs: -1 };
    return { stored: { ...recorded, ino, object }, wrote: copied.entry.size, unsettled: !copied.settled };
};

export interface Capture {
    // Undefined when nothing changed since `previous`.
    readonly manifest: SnapshotManifest | undefined;
    readonly walkedMs: number;
    readonly reused: number;
    readonly copied: number;
}

// Reads every root and writes a snapshot of it, naming what `previous` already holds unchanged.
export const captureSnapshot = async (
    store: string,
    specs: readonly AppStateRootSpec[],
    meta: SnapshotMeta,
    previous: SnapshotManifest | undefined,
): Promise<Capture> => {
    const started = performance.now();
    const live = (await Promise.all(specs.map((spec) => walkRoot(spec)))).flat();
    const walkedMs = performance.now() - started;
    const plan = planSnapshot(live, previous?.entries);
    if (!plan.changed && previous !== undefined) {
        return { manifest: undefined, walkedMs, reused: 0, copied: 0 };
    }
    const stage = join(store, "incoming", meta.id);
    await mkdir(stage, { recursive: true, mode: 0o700 });
    await mkdir(objectsDir(store), { recursive: true, mode: 0o700 });
    let made = 0;
    const building: Building = {
        store,
        specs: new Map(specs.map((spec) => [spec.id, spec])),
        previous: previous?.id,
        standing: new Set(await readdir(objectsDir(store))),
        newObject: () => `${meta.id}-${(made++).toString(36)}`,
    };
    const built = new Map<SnapshotStep, Built | undefined>();
    await mapPool(plan.steps, COPY_CONCURRENCY, async (step) => {
        built.set(step, await buildFile(building, step));
    });
    const entries: StoredEntry[] = [];
    let wrote = 0;
    const unsettled: string[] = [];
    for (const step of plan.steps) {
        const one = built.get(step);
        if (one === undefined) {
            continue;
        }
        entries.push(one.stored);
        wrote += one.wrote;
        if (one.unsettled) {
            unsettled.push(`${step.entry.root}/${step.entry.path}`);
        }
    }
    const manifest: SnapshotManifest = {
        version: 2,
        ...meta,
        roots: specs.map((spec) => ({ id: spec.id, path: spec.path })),
        entries,
        wrote,
        unsettled,
    };
    await writeFile(join(stage, "manifest.json"), JSON.stringify(manifest));
    await mkdir(snapshotsDir(store), { recursive: true, mode: 0o700 });
    await rename(stage, join(snapshotsDir(store), meta.id));
    return { manifest, walkedMs, reused: plan.reused, copied: plan.copied };
};

// An entry the snapshot read before it holds too, as the one object: thirty snapshots of the same few thousand files
// were held as thirty lists of their own, 27 MB of the daemon's heap (2026-12-22).
const sharing = (manifests: readonly SnapshotManifest[]): SnapshotManifest[] => {
    let before = new Map<string, StoredEntry>();
    return manifests.map((manifest) => {
        const held = new Map<string, StoredEntry>();
        const entries = manifest.entries.map((entry) => {
            const key = entryKey(entry);
            const was = before.get(key);
            const one =
                was !== undefined && was.ino === entry.ino && was.object === entry.object && was.mtimeMs === entry.mtimeMs && sameEntry(was, entry)
                    ? was
                    : entry;
            held.set(key, one);
            return one;
        });
        before = held;
        return { ...manifest, entries };
    });
};

// Every finished snapshot's manifest, newest first; a folder without one is a capture that never finished.
export const readManifests = async (store: string): Promise<SnapshotManifest[]> => {
    const ids = await readdir(snapshotsDir(store)).catch((): string[] => []);
    const read = await Promise.all(
        ids.map(async (id) => {
            try {
                // SAFETY: the daemon wrote it from a SnapshotManifest, the only writer of this file.
                return JSON.parse(await readFile(join(snapshotsDir(store), id, "manifest.json"), "utf8")) as SnapshotManifest;
            } catch {
                // a folder whose manifest is missing or torn is a capture that never finished, skipped as said above.
                return undefined;
            }
        }),
    );
    const finished = read.filter((manifest): manifest is SnapshotManifest => manifest?.version === 1 || manifest?.version === 2);
    return sharing(finished.toSorted((a, b) => b.takenAt - a.takenAt || (a.id < b.id ? 1 : -1)));
};

const objectsIn = (manifests: readonly SnapshotManifest[]): Set<string> => {
    const objects = new Set<string>();
    for (const { entries } of manifests) {
        for (const { object } of entries) {
            if (object !== undefined) {
                objects.add(object);
            }
        }
    }
    return objects;
};

const removeObjects = (store: string, objects: Iterable<string>): Promise<void> =>
    mapPool([...objects], COPY_CONCURRENCY, (object) => rm(join(objectsDir(store), object), { force: true }));

// Deletes the snapshots `drop` and the copies none of `keep` names.
export const removeSnapshots = async (store: string, drop: readonly SnapshotManifest[], keep: readonly SnapshotManifest[]): Promise<void> => {
    if (drop.length === 0) {
        return;
    }
    const unused = objectsIn(drop);
    for (const manifest of keep) {
        for (const { object } of manifest.entries) {
            if (object !== undefined) {
                unused.delete(object);
            }
        }
    }
    for (const { id } of drop) {
        await rm(join(snapshotsDir(store), id), { recursive: true, force: true });
    }
    await removeObjects(store, unused);
};

// Clears the copies no snapshot names: a capture or a removal a crash cut short. Only when every snapshot on disk was
// read, since one that could not be may still name copies nothing else does.
export const clearOrphans = async (store: string, manifests: readonly SnapshotManifest[]): Promise<void> => {
    const [ids, objects] = await Promise.all([snapshotsDir(store), objectsDir(store)].map((dir) => readdir(dir).catch((): string[] => [])));
    if (ids === undefined || objects === undefined || ids.length !== manifests.length) {
        return;
    }
    const named = objectsIn(manifests);
    await removeObjects(
        store,
        objects.filter((object) => !named.has(object)),
    );
};

// What a crash left half-built.
export const clearIncoming = (store: string): Promise<void> => rm(join(store, "incoming"), { recursive: true, force: true });

export interface RootRestore {
    readonly spec: AppStateRootSpec;
    readonly plan: RestorePlan<StoredEntry>;
}

// What restoring `manifest` would change in each root it holds of `specs`.
export const planRootRestores = async (manifest: SnapshotManifest, specs: readonly AppStateRootSpec[]): Promise<RootRestore[]> =>
    Promise.all(
        specs.map(async (spec) => ({
            spec,
            plan: planRestore(
                manifest.entries.filter((entry) => entry.root === spec.id),
                await walkRoot(spec),
            ),
        })),
    );

// Copied beside the file and renamed over it, so an app never opens half a file.
const putFileBack = async (from: string, to: string, entry: TreeEntry): Promise<void> => {
    const temporary = `${to}.app-state-${randomBytes(3).toString("hex")}`;
    await copyFile(from, temporary, constants.COPYFILE_FICLONE);
    await settleAttributes(temporary, entry);
    await rename(temporary, to);
};

// Puts one entry at `to` as it was recorded, a file's bytes read from `from`.
export const putEntry = async (from: string, to: string, entry: TreeEntry): Promise<void> => {
    if (entry.kind === "dir") {
        // Recursive, so a folder already standing (one only `settle` changes) is no error.
        await mkdir(to, { recursive: true });
        await settleAttributes(to, entry);
    } else if (entry.kind === "symlink") {
        await rm(to, { force: true });
        await symlink(entry.target ?? "", to);
        await settleAttributes(to, entry);
    } else {
        await putFileBack(from, to, entry);
    }
};

const putBack = (store: string, id: string, spec: AppStateRootSpec, entry: StoredEntry): Promise<void> =>
    putEntry(entry.kind === "file" ? copyOf(store, id, entry) : "", join(spec.path, entry.path), entry);

// Makes each root what the snapshot holds. The caller has made sure no app holds it open.
export const applyRestore = async (store: string, id: string, restores: readonly RootRestore[]): Promise<void> => {
    for (const { spec, plan } of restores) {
        await mkdir(spec.path, { recursive: true });
        for (const entry of plan.remove) {
            await rm(join(spec.path, entry.path), { recursive: true, force: true });
        }
        const folders = plan.create.filter((entry) => entry.kind === "dir");
        for (const entry of folders) {
            await putBack(store, id, spec, entry);
        }
        await mapPool(
            plan.create.filter((entry) => entry.kind !== "dir"),
            COPY_CONCURRENCY,
            (entry) => putBack(store, id, spec, entry),
        );
        for (const entry of plan.settle) {
            await settleAttributes(join(spec.path, entry.path), entry);
        }
    }
};
