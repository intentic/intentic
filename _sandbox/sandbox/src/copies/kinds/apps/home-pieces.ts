import { mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { z } from "zod";
import type { AppStateRootSpec } from "../../../app-state/app-state-roots.js";
import { appHomesDir, HOME_FOLDERS, type HomeFolder, homePath } from "../../../app-state/homes/home-folders.js";
import { steadyCopy } from "../../../app-state/steady-copy.js";
import type { PackedTree, Placing } from "../../kind.js";
import type { AppFolder } from "./app-folders.js";
import { type Part, putParts, putPartsBack } from "./parts.js";
import { inUse, leftBehind } from "./travelling.js";

/* ONE APP'S PART OF THE HOME, as the pieces it travels in: each a file or folder directly inside one of the home's folders
 * (`~/.config/discord`). Read where they are when nobody has them open, and from a copy made for it when an app has, since
 * a database caught half way through a change opens empty at the other end, or not at all. */

export interface HomePlaces {
    readonly home: string;
    readonly historyRoot: string;
}

const folderOf = (id: string): HomeFolder | undefined => HOME_FOLDERS.find((folder) => folder.id === id);

// One name directly in a home folder that is not the container's own there, so nothing a copy brings lands elsewhere.
export const HomePieceSchema = z.object({ home: z.string(), name: z.string().min(1).max(255) }).refine(({ home, name }) => {
    const folder = folderOf(home);
    return folder !== undefined && !folder.programs.includes(name) && name !== "." && name !== ".." && !/[/\0]/u.test(name);
}, "not a folder of an app's");
export type HomePiece = z.infer<typeof HomePieceSchema>;

/** What stands in each folder of the home, without what is the container's there. */
export const standingIn = async (places: HomePlaces): Promise<Map<string, readonly string[]>> =>
    new Map(
        await Promise.all(
            HOME_FOLDERS.map(async (folder) => {
                const names = (await readdir(homePath(places.home, folder)).catch(undefinedIfMissing)) ?? [];
                return [folder.id, names.filter((name) => !folder.programs.includes(name))] as const;
            }),
        ),
    );

export const piecesOf = (folders: readonly AppFolder[], standing: ReadonlyMap<string, readonly string[]>): HomePiece[] =>
    folders.flatMap(({ home, names }) => (names === "all" ? (standing.get(home) ?? []) : names).map((name) => ({ home, name })));

/** Where a folder of the home really is: on the history volume once it was put there (app-state/homes/), so what is moved
 *  into it is renamed on one disk. A rename through the mount over the home would be refused as crossing disks. */
export const homeBase = async (places: HomePlaces, id: string): Promise<string> => {
    const folder = folderOf(id);
    if (folder === undefined) {
        throw new Error("The copy names a folder this sandbox does not have. Update both sandboxes.");
    }
    const home = homePath(places.home, folder);
    const volume = join(appHomesDir(places.historyRoot), id);
    const [seen, kept] = await Promise.all([home, volume].map(async (path) => await stat(path).catch(undefinedIfMissing)));
    return seen !== undefined && kept !== undefined && seen.dev === kept.dev && seen.ino === kept.ino ? volume : home;
};

const homesOf = (pieces: readonly HomePiece[]): string[] => [...new Set(pieces.map(({ home }) => home))];

/** The pieces as roots to walk, one for each folder of the home. */
export const rootsOf = async (places: HomePlaces, pieces: readonly HomePiece[], fetched?: RegExp): Promise<AppStateRootSpec[]> =>
    await Promise.all(
        homesOf(pieces).map(async (home) => {
            const names = new Set(pieces.filter((piece) => piece.home === home).map(({ name }) => name));
            return {
                id: home,
                path: await homeBase(places, home),
                about: home,
                skip: (path: string, isDirectory: boolean) => !names.has(path.split("/", 1)[0] ?? "") || leftBehind(home, path, isDirectory, fetched),
            };
        }),
    );

/** Every path the pieces are open by: the home's own, and where they are kept. */
export const pathsOf = async (places: HomePlaces, pieces: readonly HomePiece[]): Promise<string[]> => {
    const paths = await Promise.all(
        pieces.map(async ({ home, name }) => [
            join(homePath(places.home, folderOf(home) ?? { path: "" }), name),
            join(await homeBase(places, home), name),
        ]),
    );
    return [...new Set(paths.flat())];
};

/** The tree a piece travels in, by its place among the pieces. */
const treeOf = (at: number): string => `state-${String(at)}`;

/** The pieces as trees, from a copy made in `scratch` when a process has any of them open. */
export const packPieces = async (
    places: HomePlaces,
    pieces: readonly HomePiece[],
    { scratch, fetched, signal }: { readonly scratch: string; readonly fetched: RegExp | undefined; readonly signal: AbortSignal },
): Promise<readonly PackedTree[]> => {
    const roots = await rootsOf(places, pieces, fetched);
    const kept = pieces.map(({ home, name }) => join(roots.find(({ id }) => id === home)?.path ?? "", name));
    if (!(await inUse(await pathsOf(places, pieces)))) {
        return pieces.map((piece, at) => ({
            name: treeOf(at),
            from: kept[at] ?? "",
            onto: "history",
            skip: (path, isDirectory) => leftBehind(piece.home, `${piece.name}/${path}`, isDirectory, fetched),
        }));
    }
    const still = join(scratch, "still");
    for (const root of roots) {
        await mkdir(join(still, root.id), { recursive: true });
        await steadyCopy(root, join(still, root.id), signal);
    }
    return pieces.map(({ home, name }, at) => ({ name: treeOf(at), from: join(still, home, name), onto: "history" }));
};

/** What stood in the pieces' places before, by which they are put back. */
export const PiecesBeforeSchema = z.array(HomePieceSchema.safeExtend({ had: z.boolean() }));
export type PiecesBefore = z.infer<typeof PiecesBeforeSchema>;

/** What stands where the pieces go, and in the folders of the home that are the app's altogether (`whole`), which it
 *  leaves: two halves of one profile would make neither. */
export const piecesBefore = async (places: HomePlaces, pieces: readonly HomePiece[], whole: readonly string[]): Promise<PiecesBefore> => {
    const standing = await standingIn(places);
    const before = pieces.map(({ home, name }) => ({ home, name, had: standing.get(home)?.includes(name) === true }));
    const more = whole.flatMap((home) =>
        (standing.get(home) ?? [])
            .filter((name) => !pieces.some((piece) => piece.home === home && piece.name === name))
            .map((name) => ({ home, name, had: true })),
    );
    return [...before, ...more];
};

const partsOf = async (places: HomePlaces, before: PiecesBefore, kept: string): Promise<Part[]> =>
    await Promise.all(
        before.map(async ({ home, name, had }) => ({ to: join(await homeBase(places, home), name), aside: join(kept, home, name), had })),
    );

/** Puts the staged pieces in place, what stood there kept for the undo: all of them, or none. */
export const placePieces = async (
    places: HomePlaces,
    pieces: readonly HomePiece[],
    before: PiecesBefore,
    { tree, keep }: Pick<Placing, "tree" | "keep">,
): Promise<void> => {
    const parts = await partsOf(places, before, await keep("history"));
    await putParts(
        parts.map((part, n) => {
            const at = pieces.findIndex(({ home, name }) => home === before[n]?.home && name === before[n].name);
            return { ...part, staged: at === -1 ? undefined : tree(treeOf(at)), comes: at !== -1 };
        }),
    );
};

/** Takes the pieces out again and puts back what stood in their places. */
export const unplacePieces = async (places: HomePlaces, before: PiecesBefore, kept: string): Promise<void> =>
    await putPartsBack(await partsOf(places, before, kept));
