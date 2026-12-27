import { readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { pathExists } from "@intentic/base/fs";
import type { Logger } from "pino";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";
import type { AppStateRootSpec } from "../app-state-roots.js";
import { readEntry, sameEntry, type TreeEntry, walkRoot } from "../app-state-tree.js";
import { applyRestore, planRootRestores, putEntry, readManifests } from "../snapshot-store.js";
import { skippedAnywhere } from "../state-leavings.js";
import { appHomesDir, type HomeFolder } from "./home-folders.js";

/* WHAT GOES INTO THE APPS' FOLDERS ON THE VOLUME (2026-12-27), once they are placed:
 * - the first time, what the newest app-state snapshot held, since a sandbox older than these folders lost its home with
 *   the container it was updated from. One app's folder at a time, whole, and only where the volume has none.
 * - in each new container, what its image bakes into these folders, which the volume now covers. Judged as dpkg judges a
 *   settings file: one nobody changed since the last image is replaced or removed with it, one somebody did is kept.
 * - in each run of a container, the locks of apps that ended with the last one go: Chromium's names a host and a process,
 *   and an app that finds another host's in its folder refuses to start, Electron's without a word. */

const EntrySchema = z.object({
    root: z.string(),
    path: z.string(),
    kind: z.enum(["file", "dir", "symlink"]),
    size: z.number(),
    mtimeMs: z.number(),
    mode: z.number(),
    uid: z.number(),
    gid: z.number(),
    target: z.string().exactOptional(),
});

// Beside `app-homes/`: for each folder, when it moved there and from which snapshot, and what the last image baked in it.
const AppHomesSchema = z.object({
    folders: z.record(z.string(), z.object({ since: z.number(), snapshot: z.string().exactOptional(), baked: z.array(EntrySchema) })),
});
export const appHomesDocument = defineDocument({
    root: "history",
    path: "app-homes.json",
    // About this sandbox's own images and volume: a target writes its own.
    portability: "derived",
    schema: AppHomesSchema,
});

const COPIES_AT_ONCE = 16;

// A snapshot's folders on their way in, on the same volume as where they go.
const incomingOf = (volume: string): string => join(volume, ".incoming");

const specOf = (folder: HomeFolder, path: string): AppStateRootSpec => ({
    id: folder.id,
    path,
    about: folder.about,
    skipTop: new Set(folder.programs),
});

const topOf = (path: string): string => path.split("/", 1)[0] ?? path;

// The newest snapshot's copy of each of `folders`, where the volume has nothing by that name yet.
const fillFromSnapshot = async (
    volume: string,
    store: string,
    folders: readonly HomeFolder[],
): Promise<{ readonly id: string; readonly restored: string[] } | undefined> => {
    const [newest] = await readManifests(store);
    if (newest === undefined) {
        return undefined;
    }
    const incoming = incomingOf(volume);
    await rm(incoming, { recursive: true, force: true });
    const here = new Map(await Promise.all(folders.map(async ({ id }) => [id, new Set(await readdir(join(volume, id)))] as const)));
    const programs = new Map(folders.map(({ id, programs: names }) => [id, new Set(names)]));
    const wanted = {
        ...newest,
        entries: newest.entries.filter(({ root, path }) => {
            const top = topOf(path);
            return here.get(root)?.has(top) === false && programs.get(root)?.has(top) === false;
        }),
    };
    const specs = folders.map((folder) => specOf(folder, join(incoming, folder.id)));
    await applyRestore(store, newest.id, await planRootRestores(wanted, specs));
    const restored: string[] = [];
    for (const { id } of folders) {
        for (const name of await readdir(join(incoming, id))) {
            await rename(join(incoming, id, name), join(volume, id, name));
            restored.push(`${id}/${name}`);
        }
    }
    await rm(incoming, { recursive: true, force: true });
    return { id: newest.id, restored };
};

export interface BakedPlan {
    readonly put: readonly TreeEntry[];
    readonly remove: readonly TreeEntry[];
}

/**
 * What a new image's own files change in a folder on the volume: `now` baked in it, `before` baked in it by the image
 * before, `live` standing on the volume, by path. A path that `before` names and `live` lacks was deleted here, and stays so.
 */
export const planBaked = (now: readonly TreeEntry[], before: readonly TreeEntry[], live: ReadonlyMap<string, TreeEntry>): BakedPlan => {
    const was = new Map(before.map((entry) => [entry.path, entry]));
    const bakes = new Set(now.map((entry) => entry.path));
    // Nobody touched it since the last image put it there.
    const untouched = (entry: TreeEntry): boolean => {
        const [standing, last] = [live.get(entry.path), was.get(entry.path)];
        return standing !== undefined && last !== undefined && sameEntry(standing, last);
    };
    return {
        put: now.filter((entry) => {
            const standing = live.get(entry.path);
            return standing === undefined ? !was.has(entry.path) : entry.kind !== "dir" && untouched(entry) && !sameEntry(standing, entry);
        }),
        remove: before.filter((entry) => entry.kind !== "dir" && !bakes.has(entry.path) && untouched(entry)),
    };
};

const bakeIn = async (folder: HomeFolder, from: string, to: string, before: readonly TreeEntry[]): Promise<TreeEntry[]> => {
    const now = await walkRoot(specOf(folder, from));
    const paths = [...new Set([...now, ...before].map((entry) => entry.path))];
    const live = new Map<string, TreeEntry>();
    await mapPool(paths, COPIES_AT_ONCE, async (path) => {
        const entry = await readEntry(folder.id, to, path);
        if (entry !== undefined) {
            live.set(path, entry);
        }
    });
    const { put, remove } = planBaked(now, before, live);
    for (const entry of put.filter(({ kind }) => kind === "dir")) {
        await putEntry("", join(to, entry.path), entry);
    }
    await mapPool(
        put.filter(({ kind }) => kind !== "dir"),
        COPIES_AT_ONCE,
        (entry) => putEntry(join(from, entry.path), join(to, entry.path), entry),
    );
    await mapPool(remove, COPIES_AT_ONCE, (entry) => rm(join(to, entry.path), { force: true }));
    return now;
};

export interface FillInput {
    readonly historyRoot: string;
    readonly folders: readonly HomeFolder[];
    // The container's own copy of a folder (place-homes.ts).
    readonly containers: (id: string) => string;
    readonly now: number;
    readonly logger: Pick<Logger, "info">;
}

/** Fills the folders on the volume for a container that has not been here before. */
export const fillHomes = async ({ historyRoot, folders, containers, now, logger }: FillInput): Promise<void> => {
    const volume = appHomesDir(historyRoot);
    const document = openDocument(appHomesDocument, join(historyRoot, appHomesDocument.path), { fallback: () => ({ folders: {} }) });
    const { folders: known } = await document.read();
    const first = folders.filter(({ id }) => known[id] === undefined);
    const filled = first.length === 0 ? undefined : await fillFromSnapshot(volume, join(historyRoot, "app-state"), first);
    if (filled !== undefined && filled.restored.length > 0) {
        logger.info(
            { snapshot: filled.id, folders: filled.restored },
            "app homes: the apps' settings and sign-ins of the last container are back, and stay on the volume from now on",
        );
    }
    const next = { ...known };
    for (const folder of folders) {
        const was = next[folder.id];
        const baked = await bakeIn(folder, containers(folder.id), join(volume, folder.id), was?.baked ?? []);
        next[folder.id] = was === undefined ? { since: now, ...(filled === undefined ? {} : { snapshot: filled.id }), baked } : { ...was, baked };
    }
    await document.update(() => ({ folders: next }));
};

// A lock names the host that took it: Chromium's and Electron's three links, Firefox's and Thunderbird's one, and
// LibreOffice's file.
const isLock = (path: string, isLink: boolean): boolean =>
    /(^|\/)(Singleton(Lock|Socket|Cookie)|libreoffice\/[^/]+\/\.lock)$/u.test(path) || (isLink && path.endsWith("/lock"));
// How far down an app keeps its lock: `Vendor/App/` in ~/.config, `<app id>/config/Vendor/App/` in ~/.var/app.
const LOCK_DEPTH = 5;

const clearIn = async (root: string, rel: string, depth: number, cleared: string[]): Promise<void> => {
    const entries = await readdir(join(root, rel), { withFileTypes: true }).catch(() => []);
    await Promise.all(
        entries.map(async (entry) => {
            const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
            if (entry.isDirectory()) {
                if (depth < LOCK_DEPTH && !skippedAnywhere(entry.name, true)) {
                    await clearIn(root, path, depth + 1, cleared);
                }
            } else if (isLock(path, entry.isSymbolicLink())) {
                await rm(join(root, path), { force: true });
                cleared.push(path);
            }
        }),
    );
};

/** Removes the single-instance locks apps left in the folders, all of apps that are gone; answers which. */
export const clearDeadLocks = async (volume: string, folders: readonly HomeFolder[]): Promise<string[]> => {
    const cleared: string[] = [];
    for (const { id } of folders) {
        const root = join(volume, id);
        if (await pathExists(root)) {
            await clearIn(root, "", 1, cleared);
        }
    }
    return cleared;
};
