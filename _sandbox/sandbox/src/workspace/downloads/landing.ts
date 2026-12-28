import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { pathExists } from "@intentic/base/fs";
import { type DownloadOrigin, DownloadOriginSchema } from "@intentic/sandbox-contract/schemas/sends";
import { z } from "zod";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { statePath, stateRelPath } from "../../state-paths.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";

/* WHERE WHAT ARRIVES IN THIS SANDBOX GOES (2026-12-28): the workspace's `downloads/`, whichever way it came (its own browser,
 * the person's browser or computer, another sandbox of theirs), under a name nothing there has. Every one of them lands
 * through here, and where each came from is written down, since a file itself does not say.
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
    // What it is called in `downloads/`, and how long it was when it landed: another file put there under its name is not it.
    name: z.string(),
    size: z.number(),
    at: z.number(),
    from: DownloadOriginSchema,
    // The browser's own record of it (browser/downloads/): its id there, its profile and the address it came from.
    download: z.object({ id: z.string(), profile: z.string(), url: z.string() }).optional(),
    // The message whose file it is a copy of.
    message: z.object({ id: z.string(), name: z.string() }).optional(),
});
export type Arrival = z.infer<typeof ArrivalSchema>;

// Newest first. Beside the browser's own files under `.intentic/local/`, which no agent and no route reads.
export const arrivalsDocument = defineDocument({ path: stateRelPath(".intentic/local/browser/", "_arrivals.json"), schema: z.object({ arrivals: z.array(ArrivalSchema) }) });
const ARRIVALS_KEPT = 1000;

const arrivalsFile = (root: string) =>
    openDocument(arrivalsDocument, statePath(root, ".intentic/local/browser/", "_arrivals.json"), { fallback: () => ({ arrivals: [] }) });

/** Where each file in `downloads/` came from, newest first; one put there by hand is not among them. */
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
        await copyFile(from, to);
        await rm(from, { force: true });
    }
};

export interface Landing extends Omit<Arrival, "name" | "at"> {
    /** The finished file, wherever it was put together. */
    readonly file: string;
    readonly name: string;
    readonly at?: number;
}

// One at a time: a name free to one is not to be taken by another before it is there.
const serialize = keyedLock<string>();

/** Moves a finished file into `downloads/` and writes down where it came from; answers its path in the workspace, or undefined where a thousand of its name are there. */
export const landDownload = async (root: string, { file, name, at = Date.now(), ...arrival }: Landing): Promise<string | undefined> =>
    serialize(root, async () => {
        const document = arrivalsFile(root);
        const folder = await downloadsFolder(root, (await document.read()).arrivals.length === 0);
        const saved = await freeFileName(folder, safeFileName(name));
        if (saved === undefined) {
            return undefined;
        }
        await move(file, join(folder, saved));
        await mkdir(dirname(statePath(root, ".intentic/local/browser/", "_arrivals.json")), { recursive: true });
        await document.update(({ arrivals }) => ({ arrivals: [{ ...arrival, name: saved, at }, ...arrivals.filter((held) => held.name !== saved)].slice(0, ARRIVALS_KEPT) }));
        publishRuntimeChange("downloads");
        return `${DOWNLOADS_FOLDER}/${saved}`;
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
