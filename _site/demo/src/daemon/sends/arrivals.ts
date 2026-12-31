import type { DownloadedFile, DownloadOrigin } from "@intentic/sandbox-contract/schemas/sends";
import { workspaceEntries } from "../../fixture/workspace";
import { holdBytes } from "../workspace/bytes";
import { makeFolder, moveEntry } from "../workspace/edits";

// WHERE EACH FILE THAT ARRIVED IS NOW, and where it came from: put in `downloads/`, moved to a folder by filing or by hand,
// and followed there. The demo's sandboxes share one tree, so each file also says whose it is.

const FOLDER = `downloads`;

export interface Landed {
    readonly at: number;
    readonly origin: string;
    readonly original?: string;
    readonly from?: DownloadOrigin;
    /** The folder it seems to belong in, and whether that is sure. */
    readonly suggested?: string;
    readonly sure?: true;
    /** It is in the Downloads of the PC the sandbox came with, this large, and in no folder of the tree. */
    readonly onPc?: number;
}
const landed = new Map<string, Landed>();

const nameOf = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1);
const folderOf = (path: string): string => (path.includes(`/`) ? path.slice(0, path.lastIndexOf(`/`)) : ``);
const freeIn = (folder: string, name: string): string => {
    const dot = name.lastIndexOf(`.`);
    const [stem, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ``];
    const at = folder === `` ? `` : `${folder}/`;
    let path = `${at}${name}`;
    for (let taken = 1; workspaceEntries().has(path); taken += 1) {
        path = `${at}${stem} (${String(taken)})${end}`;
    }
    return path;
};

export const land = (name: string, bytes: Uint8Array<ArrayBuffer> | number, how: Landed, folder: string = FOLDER): string => {
    const path = freeIn(folder, name);
    if (typeof bytes === `number`) {
        workspaceEntries().set(path, bytes);
    } else {
        holdBytes(path, bytes);
    }
    landed.set(path, how);
    return path;
};

/** One the PC downloaded, by the id a list names it with: it has no path. */
export const landOnPc = (name: string, size: number, how: Landed): string => {
    const id = `pc:${String(how.at)}/${name}`;
    landed.set(id, { ...how, onPc: size });
    return id;
};
export const isLanded = (path: string): boolean => landed.has(path);

/** Everything a move in the tree carried along that had arrived here, at its new path; what filing guessed goes with the move. */
export const followMove = (from: string, to: string): void => {
    const moved = Array.from(landed).filter(([path]) => path === from || path.startsWith(`${from}/`));
    for (const [path, { suggested: _suggested, sure: _sure, ...how }] of moved) {
        landed.delete(path);
        landed.set(to + path.slice(from.length), how);
    }
};

/** Puts one that arrived in a folder, made if there is none, and answers where it is. */
export const moveLanded = (path: string, folder: string): string => {
    const held = landed.get(path);
    if (held?.onPc !== undefined) {
        const { onPc, suggested: _suggested, sure: _sure, ...how } = held;
        landed.delete(path);
        makeFolder(folder);
        return land(nameOf(path), onPc, how, folder);
    }
    if (folderOf(path) === folder) {
        return path;
    }
    const to = freeIn(folder, nameOf(path));
    makeFolder(folder);
    moveEntry(path, to);
    followMove(path, to);
    return to;
};

/** What filing makes of one still in `downloads/`; nothing takes back what it said. */
export const suggestLanded = (path: string, guess: Pick<Landed, `suggested` | `sure`>): void => {
    const how = landed.get(path);
    if (how !== undefined) {
        const { suggested: _suggested, sure: _sure, ...rest } = how;
        landed.set(path, { ...rest, ...guess });
    }
};

export const restoreLanded = (path: string): string | undefined => {
    const held = landed.get(path);
    if (held?.original === undefined) {
        return undefined;
    }
    const { original, ...how } = held;
    const to = freeIn(folderOf(path), original);
    moveEntry(path, to);
    landed.delete(path);
    landed.set(to, how);
    return to;
};

export const hostOf = (path: string): string | undefined => {
    const from = landed.get(path)?.from;
    return from?.kind === `web` ? from.host : undefined;
};

/** The files that arrived in one of the demo's sandboxes and are still in its tree. */
export const arrivedIn = (origin: string): DownloadedFile[] =>
    [...landed].flatMap(([path, how]) => {
        const entry = how.onPc ?? workspaceEntries().get(path);
        if (entry === undefined || how.origin !== origin) {
            return [];
        }
        const folder = how.onPc === undefined ? folderOf(path) : FOLDER;
        return [
            {
                id: path,
                name: nameOf(path),
                ...(how.onPc === undefined ? { path } : { onPc: true as const }),
                at: how.at,
                state: `here` as const,
                size: typeof entry === `number` ? entry : entry.length,
                ...(how.original === undefined ? {} : { original: how.original }),
                ...(how.from === undefined ? {} : { from: how.from }),
                ...(folder === FOLDER ? {} : { folder }),
                ...(how.suggested === undefined ? {} : { suggested: how.suggested }),
                ...(how.sure === undefined ? {} : { sure: how.sure }),
            },
        ];
    });
