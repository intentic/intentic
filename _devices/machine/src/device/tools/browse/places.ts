import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { homeDir } from "@intentic/local-agent";
import type { ComputerPlace } from "@intentic/sandbox-contract/schemas/computer-files";
import { type Fence, realPathOf } from "../../policy.js";
import { folderName } from "./entries.js";

// WHERE A PERSON STARTS LOOKING: the folders this device allows, and the usual ones inside them (Desktop, Documents…),
// which on a Polish or a German Linux have names of their own and on Windows may live in OneDrive.

type Usual = Exclude<ComputerPlace["kind"], "home" | "folder">;

const ENGLISH: readonly (readonly [Usual, string])[] = [
    ["desktop", "Desktop"],
    ["documents", "Documents"],
    ["downloads", "Downloads"],
    ["pictures", "Pictures"],
    ["music", "Music"],
    ["videos", process.platform === "darwin" ? "Movies" : "Videos"],
];

const XDG: Readonly<Record<Usual, string>> = {
    desktop: "XDG_DESKTOP_DIR",
    documents: "XDG_DOCUMENTS_DIR",
    downloads: "XDG_DOWNLOAD_DIR",
    pictures: "XDG_PICTURES_DIR",
    music: "XDG_MUSIC_DIR",
    videos: "XDG_VIDEOS_DIR",
};

/** The folder a user-dirs.dirs names for `key` (`XDG_DESKTOP_DIR="$HOME/Pulpit"`); none where it is unset or is the home folder itself. */
const xdgFolder = (text: string, key: string, home: string): string | undefined => {
    const value = new RegExp(`^\\s*${key}="(.*)"\\s*$`, "m")
        .exec(text)?.[1]
        ?.replace(/^\$HOME(?=\/|$)/, home)
        .replace(/\/+$/, "");
    return value === undefined || value === home || !value.startsWith("/") ? undefined : value;
};

const usualFolders = async (home: string): Promise<readonly (readonly [Usual, string])[]> => {
    const xdg = process.platform === "linux" ? await readFile(join(home, ".config", "user-dirs.dirs"), "utf8").catch(undefinedIfMissing) : undefined;
    const oneDrive = process.platform === "win32" ? process.env["OneDrive"] : undefined;
    return ENGLISH.flatMap(([kind, name]) => {
        const named = xdg === undefined ? undefined : xdgFolder(xdg, XDG[kind], home);
        return [named, oneDrive === undefined ? undefined : join(oneDrive, name), join(home, name)].flatMap((path) =>
            path === undefined ? [] : [[kind, path] as const],
        );
    });
};

// allow(silent-catch): a folder that is not there, or cannot be looked at, is not somewhere to start
const isFolder = async (path: string): Promise<boolean> =>
    await stat(path).then(
        (info) => info.isDirectory(),
        () => false,
    );

/** The allowed folders that are here, in the card's order, then the usual ones inside them, each once. */
export const placesIn = async (fence: Fence): Promise<ComputerPlace[]> => {
    const home = homeDir();
    const realHome = await realPathOf(home);
    // Each usual folder as it really is, the first of its kind that is there.
    const usual = new Map<string, Usual>();
    for (const [kind, path] of await usualFolders(home)) {
        const real = await realPathOf(path);
        if (![...usual.values()].includes(kind) && !usual.has(real) && (await isFolder(real))) {
            usual.set(real, kind);
        }
    }
    const roots: ComputerPlace[] = [];
    for (const path of new Set(fence.roots)) {
        if (await isFolder(path)) {
            roots.push({ kind: path === realHome ? "home" : (usual.get(path) ?? "folder"), name: folderName(path), path });
        }
    }
    const inside = [...usual].filter(([path]) => fence.allows(path) && !roots.some((root) => root.path === path));
    return [...roots, ...inside.map(([path, kind]) => ({ kind, name: folderName(path), path }))];
};
