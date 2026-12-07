import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, lchown, link, lstat, mkdir, readdir, readFile, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { errnoCode } from "@intentic/base/errors";
import type { AppStateTrigger } from "@intentic/sandbox-contract/schemas/app-state";
import type { AppStateRootSpec } from "./app-state-roots.js";
import { readEntry, sameEntry, type TreeEntry, walkRoot } from "./app-state-tree.js";
import { planRestore, type RestorePlan } from "./restore-plan.js";
import { planSnapshot, type SnapshotStep, type StoredEntry } from "./snapshot-plan.js";

/* THE STORE, on the history volume (`app-state/` there): `snapshots/<id>/tree/<root>/…` holds each snapshot's files and
 * `snapshots/<id>/manifest.json` what they are, written last, so a snapshot without one was never finished. A snapshot
 * is built under `incoming/<id>/` and renamed into place whole. The history volume, rather than beside each root, since
 * one store links across every snapshot whichever root a file came from, nothing the workspace syncs or exports sees
 * it, and the home roots it takes are on the container's own layer, which a recreate throws away. */

export interface SnapshotMeta {
    readonly id: string;
    readonly takenAt: number;
    readonly trigger: AppStateTrigger;
    readonly conversationId?: string;
    readonly note?: string;
}

export interface SnapshotManifest extends SnapshotMeta {
    readonly version: 1;
    readonly roots: readonly { readonly id: string; readonly path: string }[];
    readonly entries: readonly StoredEntry[];
    // Bytes copied rather than linked.
    readonly wrote: number;
    // `<root>/<path>` of files that changed on every try while they were copied.
    readonly unsettled: readonly string[];
}

// Files copied at once: enough to keep a disk busy, few enough to leave the turn's own start room.
const COPY_CONCURRENCY = 16;
// Tries at a copy that holds still: a file written to while it is copied is copied again.
const COPY_TRIES = 3;

const snapshotsDir = (store: string): string => join(store, "snapshots");
const treeOf = (store: string, id: string, root: string): string => join(snapshotsDir(store), id, "tree", root);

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

// `previous` is the snapshot a `link` step links to.
const buildFile = async (
    store: string,
    stage: string,
    specs: ReadonlyMap<string, AppStateRootSpec>,
    step: SnapshotStep,
    previous: string | undefined,
): Promise<Built | undefined> => {
    const { entry } = step;
    const to = join(stage, "tree", entry.root, entry.path);
    if (step.action === "symlink") {
        await symlink(entry.target ?? "", to);
        await settleAttributes(to, entry);
        return { stored: { ...entry, ino: 0 }, wrote: 0, unsettled: false };
    }
    if (step.action === "link" && step.from !== undefined && previous !== undefined) {
        const linked = await link(join(treeOf(store, previous, entry.root), entry.path), to).then(
            () => true,
            () => false,
        );
        if (linked) {
            return { stored: step.from, wrote: 0, unsettled: false };
        }
    }
    const spec = specs.get(entry.root);
    const copied = spec === undefined ? undefined : await copyIn(spec, entry, to);
    if (copied === undefined) {
        return undefined;
    }
    await settleAttributes(to, copied.entry);
    const { ino } = await lstat(to);
    // A copy that never held still is recorded as changed, so the next snapshot copies the file again.
    const recorded = copied.settled ? copied.entry : { ...copied.entry, mtimeMs: -1 };
    return { stored: { ...recorded, ino }, wrote: copied.entry.size, unsettled: !copied.settled };
};

export interface Capture {
    // Undefined when nothing changed since `previous`.
    readonly manifest: SnapshotManifest | undefined;
    readonly walkedMs: number;
    readonly linked: number;
    readonly copied: number;
}

// Reads every root and writes a snapshot of it, linking what `previous` already holds unchanged.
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
        return { manifest: undefined, walkedMs, linked: 0, copied: 0 };
    }
    const stage = join(store, "incoming", meta.id);
    await mkdir(stage, { recursive: true, mode: 0o700 });
    await Promise.all(specs.map((spec) => mkdir(join(stage, "tree", spec.id), { recursive: true })));
    const folders = plan.steps.filter((step) => step.action === "mkdir");
    for (const { entry } of folders) {
        await mkdir(join(stage, "tree", entry.root, entry.path));
    }
    const byRoot = new Map(specs.map((spec) => [spec.id, spec]));
    const built = new Map<string, Built | undefined>();
    await mapPool(
        plan.steps.filter((step) => step.action !== "mkdir"),
        COPY_CONCURRENCY,
        async (step) => {
            built.set(`${step.entry.root}/${step.entry.path}`, await buildFile(store, stage, byRoot, step, previous?.id));
        },
    );
    // Folders last, so one the app keeps read-only still took its files.
    for (const { entry } of folders.toReversed()) {
        await settleAttributes(join(stage, "tree", entry.root, entry.path), entry);
    }
    const entries: StoredEntry[] = [];
    let wrote = 0;
    const unsettled: string[] = [];
    for (const step of plan.steps) {
        if (step.action === "mkdir") {
            entries.push({ ...step.entry, ino: 0 });
            continue;
        }
        const one = built.get(`${step.entry.root}/${step.entry.path}`);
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
        version: 1,
        ...meta,
        roots: specs.map((spec) => ({ id: spec.id, path: spec.path })),
        entries,
        wrote,
        unsettled,
    };
    await writeFile(join(stage, "manifest.json"), JSON.stringify(manifest));
    await mkdir(snapshotsDir(store), { recursive: true, mode: 0o700 });
    await rename(stage, join(snapshotsDir(store), meta.id));
    return { manifest, walkedMs, linked: plan.linked, copied: plan.copied };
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
                // allow(silent-catch): a folder whose manifest is missing or torn is a capture that never finished, skipped as said above.
                return undefined;
            }
        }),
    );
    return read.filter((manifest): manifest is SnapshotManifest => manifest?.version === 1).toSorted((a, b) => b.takenAt - a.takenAt || (a.id < b.id ? 1 : -1));
};

export const removeSnapshot = (store: string, id: string): Promise<void> => rm(join(snapshotsDir(store), id), { recursive: true, force: true });

// What a crash left half-built.
export const clearIncoming = (store: string): Promise<void> => rm(join(store, "incoming"), { recursive: true, force: true });

export interface RootRestore {
    readonly spec: AppStateRootSpec;
    readonly plan: RestorePlan;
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

const putBack = async (store: string, id: string, spec: AppStateRootSpec, entry: TreeEntry): Promise<void> => {
    const to = join(spec.path, entry.path);
    if (entry.kind === "dir") {
        // Recursive, so a folder already standing (one only `settle` changes) is no error.
        await mkdir(to, { recursive: true });
        await settleAttributes(to, entry);
    } else if (entry.kind === "symlink") {
        await rm(to, { force: true });
        await symlink(entry.target ?? "", to);
        await settleAttributes(to, entry);
    } else {
        await putFileBack(join(treeOf(store, id, spec.id), entry.path), to, entry);
    }
};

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
