import { constants, copyFile, lstat, mkdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, sep } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { pathExists } from "@intentic/base/fs";
import { type DownloadOrigin, DownloadOriginSchema } from "@intentic/sandbox-contract/schemas/sends";
import { z } from "zod";
import type { Reformat } from "../../filing/reformat.js";
import { opt } from "../../opt.js";
import { discardCopy, encodeImage, OriginalSchema, restoreImage } from "./originals.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { statePath, stateRelPath } from "../../state-paths.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";

/* WHERE WHAT ARRIVES IN THIS SANDBOX GOES (2026-12-28): the workspace's `downloads/`, whichever way it came (its own browser,
 * the person's browser or computer, another sandbox of theirs), under a name nothing there has. Every one of them lands
 * through here, and where each came from is written down, since a file itself does not say.
 *
 * Or in the folder of the workspace it belongs in, where the sandbox files what arrives (filing/, which says so through
 * `placeArrivalsBy`): moved there once, as it lands, and still one of what arrived.
 *
 * A file is never deleted from there but by a person: what a browser fetched was once kept apart for a week and then
 * dropped, unsaid. */

export const DOWNLOADS_FOLDER = "downloads";

/** A name somebody else chose, made safe to be one file in one folder: no separators, no control characters, no leading dots, never too long. */
export const safeFileName = (suggested: string): string => {
    const cleaned = suggested
        .replace(/[\u0000-\u001f\u007f/\\]/gu, "_")
        .replace(/^[.\s]+/u, "")
        .trim();
    const short = cleaned.length > 200 ? cleaned.slice(0, 200) : cleaned;
    return short === "" ? "download" : short;
};

/** `name`, `name (1)`, `name (2)`…: what a file is called where its own name is taken. */
export function* namesFor(name: string): Generator<string> {
    const ext = extname(name);
    const stem = name.slice(0, name.length - ext.length);
    yield name;
    for (let at = 1; at < 1000; at += 1) {
        yield `${stem} (${String(at)})${ext}`;
    }
}

/** The first of `namesFor` that is free in `folder`, so nothing there is replaced; undefined past a thousand. */
export const freeFileName = async (folder: string, name: string): Promise<string | undefined> => {
    for (const candidate of namesFor(name)) {
        if (!(await pathExists(join(folder, candidate)))) {
            return candidate;
        }
    }
    return undefined;
};

const ArrivalSchema = z.object({
    // What it is called where it is, and how long it was when it landed or was last moved (isArrivalNow).
    name: z.string(),
    size: z.number(),
    at: z.number(),
    // Absent for one put in `downloads/` by hand, which is written down only once it is filed or a folder is suggested.
    from: DownloadOriginSchema.optional(),
    // The folder it is in where that is not `downloads/`: filed as it landed, or moved there since. "" is the workspace's top.
    folder: z.string().optional(),
    // While it is in `downloads/`: the folder it seems to belong in, and whether it would go there by itself as it landed.
    suggested: z.string().optional(),
    sure: z.literal(true).optional(),
    // Nobody moved it since it was filed, so one who does says the filing was wrong.
    filed: z.literal(true).optional(),
    original: OriginalSchema.optional(),
    // The browser's own record of it (browser/downloads/): its id there, its profile, the address it came from and the title
    // of the page it was started on.
    download: z.object({ id: z.string(), profile: z.string(), url: z.string(), page: z.string().optional() }).optional(),
    // The message whose file it is a copy of.
    message: z.object({ id: z.string(), name: z.string() }).optional(),
});
export type Arrival = z.infer<typeof ArrivalSchema>;
/** Whether the file of `size` where `held` says it is, is the one that arrived. In `downloads/` one of another length was put
 *  there since; in the folder it went to it is worked on, and stays the one that arrived. */
export const isArrivalNow = (held: Arrival, size: number): boolean => held.folder !== undefined || held.size === size;

// Newest first. Beside the browser's own files under `.intentic/local/`, which no agent and no route reads.
export const arrivalsDocument = defineDocument({ path: stateRelPath(".intentic/local/browser/", "_arrivals.json"), schema: z.object({ arrivals: z.array(ArrivalSchema) }) });
const ARRIVALS_KEPT = 1000;

const arrivalsFile = (root: string) =>
    openDocument(arrivalsDocument, statePath(root, ".intentic/local/browser/", "_arrivals.json"), { fallback: () => ({ arrivals: [] }) });

/** An arrival's file, from the workspace's root. */
export const arrivalPath = ({ folder = DOWNLOADS_FOLDER, name }: Pick<Arrival, "folder" | "name">): string =>
    folder === "" ? name : `${folder}/${name}`;

/** The folder a workspace path is in; "" for the workspace's own top. */
export const folderOfPath = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const placeOf = (folder: string): Pick<Arrival, "folder"> => (folder === DOWNLOADS_FOLDER ? {} : { folder });

/** Where each file that arrived came from, newest first; one put in `downloads/` by hand may not be among them. */
export const arrivalsIn = async (root: string): Promise<readonly Arrival[]> => (await arrivalsFile(root).read()).arrivals;

// Said in the folder itself, for whoever opens it.
const IGNORES = "# Files downloaded here are left out of the project's history. Delete this file to keep them in it.\n*\n";

const unlessThere = (error: NodeJS.ErrnoException): undefined => {
    if (error.code !== "EEXIST") {
        throw error;
    }
    return undefined;
};

// `downloads/`, made if it is not there. It ignores itself, so a project at the workspace's root never saves a film: said
// as the folder is made and as the first file lands, and not again to whoever took it out.
const downloadsFolder = async (root: string, isFirst: boolean): Promise<string> => {
    const folder = join(root, DOWNLOADS_FOLDER);
    const isMade = (await mkdir(folder, { recursive: true })) !== undefined;
    if (isMade || isFirst) {
        await writeFile(join(folder, ".gitignore"), IGNORES, { flag: "wx" }).catch(unlessThere);
    }
    return folder;
};

// A move where both ends are on one disk, a copy where they are not.
const move = async (from: string, to: string): Promise<void> => {
    try {
        await rename(from, to);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") {
            throw error;
        }
        await copyFile(from, to, constants.COPYFILE_EXCL);
        await rm(from, { force: true });
    }
};

/* WHERE EACH ONE GOES (filing/): asked before it lands, since it is moved once and never after somebody has seen it. */

export interface Placing {
    readonly reformat?: Reformat;
    /** The folder it goes to instead of `downloads/`. */
    readonly folder?: string | undefined;
    /** The folder suggested for it while it stays there, and whether the sandbox was sure. */
    readonly suggested?: string | undefined;
    readonly sure?: true | undefined;
}
export interface PlacedNow extends Placing {
    /** An answer that was not in time: the file lands in `downloads/`, and this is written beside it once it comes. */
    readonly late?: Promise<Placing>;
}
/** A finished file about to land, still wherever it was put together. */
export interface LandingFile {
    readonly at?: number;
    readonly file: string;
    readonly name: string;
    readonly size: number;
    readonly from: DownloadOrigin;
    /** The title of the page it was started on, where one is known. */
    readonly page?: string | undefined;
}
export interface Placer {
    /** A file is on its way, so the answer is wanted soon. */
    readonly coming: () => void;
    readonly place: (landing: LandingFile) => Promise<PlacedNow>;
}

let placer: Placer | undefined;
/** Says who decides where a file goes; `undefined` lands every one in `downloads/`. */
export const placeArrivalsBy = (next: Placer | undefined): void => {
    placer = next;
};
/** Says a file has begun to arrive. */
export const arrivalComing = (): void => placer?.coming();

/** Whether `folder` is a real folder of the workspace, reached through no link: nothing that arrives is put outside it. */
export const isWorkspaceFolder = async (root: string, folder: string): Promise<boolean> => {
    const [base, real] = await Promise.all([realpath(root), realpath(join(root, folder)).catch(() => undefined)]);
    return real !== undefined && real.startsWith(`${base}${sep}`) && real === join(base, folder) && (await stat(real)).isDirectory();
};

export interface Landing extends Omit<Arrival, "name" | "at" | "folder" | "suggested" | "sure" | "filed" | "original"> {
    /** The finished file, wherever it was put together. */
    readonly file: string;
    readonly name: string;
    readonly at?: number;
    readonly from: DownloadOrigin;
    /** It goes to `downloads/` whatever it is: it is somebody's who sees no other folder, or it arrived long ago. */
    readonly stays?: boolean;
    /** Where it goes, settled already, so nothing is asked: by the filing itself, or by somebody. */
    readonly into?: { readonly folder: string; readonly by: "filing" | "person"; readonly reformat?: Reformat };
}

// One at a time: a name free to one is not to be taken by another before it is there.
const serialize = keyedLock<string>();

const recorded = async (root: string, change: (arrivals: readonly Arrival[]) => readonly Arrival[]): Promise<void> => {
    await mkdir(dirname(statePath(root, ".intentic/local/browser/", "_arrivals.json")), { recursive: true });
    // A copy lasts as long as its download record, including moves and renames.
    let dropped: Arrival[] = [];
    await arrivalsFile(root).update(({ arrivals }) => {
        const kept = change(arrivals).slice(0, ARRIVALS_KEPT);
        const copies = new Set(kept.map((one) => one.original?.copy?.id));
        dropped = arrivals.filter((one) => one.original?.copy && !copies.has(one.original.copy.id));
        return { arrivals: kept };
    });
    for (const one of dropped) {
        await discardCopy(root, one.original).catch(() => undefined);
    }
    publishRuntimeChange("downloads");
};

const others = (arrivals: readonly Arrival[], ...paths: readonly string[]): readonly Arrival[] => arrivals.filter((held) => !paths.includes(arrivalPath(held)));

/** Moves a finished file into `downloads/`, or the folder it belongs in, and writes down where it came from; answers its path in the workspace, or undefined where a thousand of its name are there. */
export const landDownload = async (root: string, { file, name, at = Date.now(), stays = false, into, ...arrival }: Landing): Promise<string | undefined> => {
    // no answer is a file in `downloads/`, as before anything was filed.
    const asked = async (): Promise<PlacedNow> =>
        (await placer
            ?.place({ at, file, name: safeFileName(name), size: arrival.size, from: arrival.from, page: arrival.download?.page })
            .catch(() => undefined)) ?? {};
    const placed: PlacedNow =
        into === undefined
            ? stays
                ? {}
                : await asked()
            : into.folder === DOWNLOADS_FOLDER
              ? {}
              : { folder: into.folder, ...opt("reformat", into.by === "filing" ? into.reformat : undefined) };
    const path = await serialize(root, async () => {
        const filed = placed.folder !== undefined && (await isWorkspaceFolder(root, placed.folder)) ? placed.folder : undefined;
        const isFirst = !(await arrivalsIn(root)).some((held) => held.folder === undefined);
        const folder = filed === undefined ? await downloadsFolder(root, isFirst) : join(root, filed);
        const source = safeFileName(name);
        const plan = filed === undefined || arrival.from.kind === "contact" ? undefined : placed.reformat;
        const proposed = plan === undefined ? undefined : await freeFileName(folder, safeFileName(plan.name));
        const encoded =
            plan?.image && proposed !== undefined
                ? await encodeImage(root, file, join(folder, proposed), source, plan.image).catch(() => undefined)
                : undefined;
        // A failed conversion must never give original bytes a new extension.
        const changed = proposed !== undefined && (encoded !== undefined || plan?.image === undefined);
        const saved = changed ? proposed : await freeFileName(folder, source);
        if (saved === undefined) {
            return undefined;
        }
        if (encoded === undefined) {
            await move(file, join(folder, saved));
        }
        const landed: Arrival = {
            ...arrival,
            ...opt("original", encoded?.original ?? (changed && saved !== source ? { name: source } : undefined)),
            size: encoded?.size ?? arrival.size,
            name: saved,
            at,
            ...(filed === undefined ? suggestionOf(placed) : { ...placeOf(filed), ...(into?.by === "person" ? {} : { filed: true as const }) }),
        };
        await recorded(root, (arrivals) => [landed, ...others(arrivals, arrivalPath(landed))]);
        await encoded?.finish().catch(() => undefined);
        return arrivalPath(landed);
    });
    if (path !== undefined && placed.late !== undefined) {
        void placed.late.then((late) => suggestFor(root, path, late)).catch(() => undefined);
    }
    return path;
};

const suggestionOf = ({ suggested, sure }: Placing): Pick<Arrival, "suggested" | "sure"> =>
    suggested === undefined ? {} : { suggested, ...(sure === true ? { sure } : {}) };

const withoutPlacing = ({ folder: _folder, suggested: _suggested, sure: _sure, filed: _filed, ...held }: Arrival): Arrival => held;

// The record of a file that is where `path` says now: its own, or a new one for a file somebody put in `downloads/` by hand.
const recordOf = async (root: string, path: string, arrivals: readonly Arrival[]): Promise<Arrival | undefined> => {
    const info = await lstat(join(root, path)).catch(() => undefined);
    if (info?.isFile() !== true) {
        return undefined;
    }
    const known = arrivals.find((held) => arrivalPath(held) === path && isArrivalNow(held, info.size));
    if (known === undefined && (folderOfPath(path) !== DOWNLOADS_FOLDER || basename(path).startsWith("."))) {
        return undefined;
    }
    if (known === undefined) {
        return { name: basename(path), size: info.size, at: Math.floor(info.mtimeMs) };
    }
    return known.size === info.size ? known : { ...known, size: info.size };
};

/** Writes down the folder suggested for a file in `downloads/`, or takes back what was; a file that left meanwhile keeps its own record. */
export const suggestFor = async (root: string, path: string, placing: Placing): Promise<void> =>
    serialize(root, async () => {
        const arrivals = await arrivalsIn(root);
        const held = folderOfPath(path) === DOWNLOADS_FOLDER ? await recordOf(root, path, arrivals) : undefined;
        if (held === undefined || (placing.suggested === undefined && held.suggested === undefined)) {
            return;
        }
        const next = { ...withoutPlacing(held), ...suggestionOf(placing) };
        await recorded(root, (all) =>
            arrivals.includes(held) ? all.map((one) => (arrivalPath(one) === path ? next : one)) : [next, ...others(all, path)],
        );
    });

/** An arrival that went from one folder to another, as it was and as it is. */
export interface MovedArrival {
    readonly before: Arrival;
    readonly after: Arrival;
}

const movedListeners = new Set<(moved: readonly MovedArrival[]) => void>();
/** Hears of every arrival that went to another place or another name, for whoever holds its path. */
export const onArrivalsMoved = (listener: (moved: readonly MovedArrival[]) => void): (() => void) => {
    movedListeners.add(listener);
    return () => movedListeners.delete(listener);
};
const tellMoved = (moved: readonly MovedArrival[]): void => {
    for (const listener of movedListeners) {
        listener(moved);
    }
};

/** Moves a file that arrived into `folder`, under a name free there; undefined where there is no such file or folder, or a thousand of its name. */
export const moveArrival = async (root: string, path: string, folder: string): Promise<MovedArrival | undefined> =>
    serialize(root, async () => {
        const before = await recordOf(root, path, await arrivalsIn(root));
        if (before === undefined) {
            return undefined;
        }
        if (folder === folderOfPath(path)) {
            return { before, after: before };
        }
        const into = folder === DOWNLOADS_FOLDER ? await downloadsFolder(root, false) : (await isWorkspaceFolder(root, folder)) ? join(root, folder) : undefined;
        const name = into === undefined ? undefined : await freeFileName(into, before.name);
        if (into === undefined || name === undefined) {
            return undefined;
        }
        await move(join(root, path), join(into, name));
        const after: Arrival = { ...withoutPlacing(before), name, ...placeOf(folder) };
        // in its own place in the list: it arrived when it did.
        await recorded(root, (arrivals) => [after, ...others(arrivals, path, arrivalPath(after))].toSorted((a, b) => b.at - a.at));
        tellMoved([{ before, after }]);
        return { before, after };
    });

/** Undo formatting in place, keeping the filing decision and teaching no folder rule. */
export const restoreArrival = async (root: string, path: string): Promise<string | undefined> =>
    serialize(root, async () => {
        const before = await recordOf(root, path, await arrivalsIn(root));
        if (before?.original === undefined) {
            return undefined;
        }
        const { original, ...rest } = before;
        const folder = join(root, folderOfPath(path));
        const source = safeFileName(original.name);
        const name = source === before.name ? source : await freeFileName(folder, source);
        if (name === undefined) {
            return undefined;
        }
        const from = join(root, path);
        const to = join(folder, name);
        const size = original.copy === undefined ? before.size : await restoreImage(root, from, to, original.copy).catch(() => undefined);
        if (size === undefined) {
            return undefined;
        }
        if (original.copy === undefined && from !== to) {
            await move(from, to);
        }
        const after: Arrival = { ...rest, name, size };
        await recorded(root, (all) => [after, ...others(all, path, arrivalPath(after))].toSorted((a, b) => b.at - a.at));
        tellMoved([{ before, after }]);
        return arrivalPath(after);
    });

/** Takes a file that arrived out of the workspace, to `file`, where nothing may be yet; answers what it was, or undefined where it is not there or something is in its place. */
export const releaseArrival = async (root: string, path: string, file: string): Promise<Arrival | undefined> =>
    serialize(root, async () => {
        const held = await recordOf(root, path, await arrivalsIn(root));
        if (held === undefined || (await pathExists(file))) {
            return undefined;
        }
        if (held.original?.copy !== undefined) {
            if ((await restoreImage(root, join(root, path), file, held.original.copy).catch(() => undefined)) === undefined) {
                return undefined;
            }
        } else {
            await move(join(root, path), file);
        }
        await recorded(root, (arrivals) => others(arrivals, path));
        return held;
    });

// One arrival after `from` became `to`. A file that rode along inside a folder, or was renamed where it is, is as filed
// as it was; one moved to another folder is where somebody put it.
const followed = (before: Arrival, from: string, to: string): Arrival => {
    const path = `${to}${arrivalPath(before).slice(from.length)}`;
    const { folder: _folder, ...held } = before;
    const chosen = arrivalPath(before) === from && folderOfPath(from) !== folderOfPath(to);
    return { ...(chosen ? withoutPlacing(before) : held), name: basename(path), ...placeOf(folderOfPath(path)) };
};

/** Follows a file or a folder somebody moved or renamed in the workspace, so what arrived in it is still found; answers each arrival that went with it. */
export const arrivalsMoved = async (root: string, from: string, to: string): Promise<readonly MovedArrival[]> =>
    serialize(root, async () => {
        const went = (path: string): boolean => path === from || path.startsWith(`${from}/`);
        const along = await Promise.all(
            (await arrivalsIn(root))
                .filter((held) => went(arrivalPath(held)))
                .map(async (before) => {
                    const after = followed(before, from, to);
                    const size = (await lstat(join(root, arrivalPath(after))).catch(() => undefined))?.size;
                    return size !== undefined && isArrivalNow(before, size) ? [{ before, after: { ...after, size } }] : [];
                }),
        );
        const moved = along.flat();
        if (moved.length > 0) {
            const after = new Map(moved.map((one) => [arrivalPath(one.before), one.after]));
            const taken = new Set(moved.map((one) => arrivalPath(one.after)));
            await recorded(root, (all) =>
                all.flatMap((held) => {
                    const path = arrivalPath(held);
                    return after.get(path) ?? (taken.has(path) ? [] : [held]);
                }),
            );
            tellMoved(moved);
        }
        return moved;
    });

export const NAME_TAKEN = `${DOWNLOADS_FOLDER} already holds a thousand files of that name.`;

/* WHAT IS ON ITS WAY HERE, for the list to show it coming: held in memory, since nothing of it outlives the daemon. */

export interface Arriving {
    readonly id: string;
    readonly name: string;
    readonly at: number;
    readonly size?: number | undefined;
    readonly received: number;
    readonly from: DownloadOrigin;
}

const under = new Map<string, Arriving & { readonly heardAt: number }>();
// One nothing more came of for this long has stopped: its sender went away, and says so there.
const QUIET_MS = 10 * 60_000;

export const arriving = {
    /** Says a file is coming, or that more of it has. */
    heard: (file: Arriving, now = Date.now()): void => {
        if (!under.has(file.id)) {
            arrivalComing();
        }
        under.set(file.id, { ...file, at: under.get(file.id)?.at ?? file.at, heardAt: now });
        publishRuntimeChange("downloads");
    },
    /** It is here, or not coming. */
    over: (id: string): void => {
        if (under.delete(id)) {
            publishRuntimeChange("downloads");
        }
    },
    list: (now = Date.now()): readonly Arriving[] => [...under.values()].filter((file) => now - file.heardAt < QUIET_MS),
};
