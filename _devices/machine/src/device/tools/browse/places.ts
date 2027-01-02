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

const XDG_PATTERNS = {
    desktop: /^\s*XDG_DESKTOP_DIR="(.*)"\s*$/m,
    documents: /^\s*XDG_DOCUMENTS_DIR="(.*)"\s*$/m,
    downloads: /^\s*XDG_DOWNLOAD_DIR="(.*)"\s*$/m,
    pictures: /^\s*XDG_PICTURES_DIR="(.*)"\s*$/m,
    music: /^\s*XDG_MUSIC_DIR="(.*)"\s*$/m,
    videos: /^\s*XDG_VIDEOS_DIR="(.*)"\s*$/m,
} as const satisfies Readonly<Record<Usual, RegExp>>;

/** The folder a user-dirs.dirs names for `key` (`XDG_DESKTOP_DIR="$HOME/Pulpit"`); none where it is unset or is the home folder itself. */
const xdgFolder = (text: string, kind: Usual, home: string): string | undefined => {
    const value = XDG_PATTERNS[kind]
        .exec(text)?.[1]
        ?.replace(/^\$HOME(?=\/|$)/, home)
        .replace(/\/+$/, "");
    return value === undefined || value === home || !value.startsWith("/") ? undefined : value;
};

const usualFolders = async (home: string): Promise<readonly (readonly [Usual, string])[]> => {
    const xdg = process.platform === "linux" ? await readFile(join(home, ".config", "user-dirs.dirs"), "utf8").catch(undefinedIfMissing) : undefined;
    const oneDrive = process.platform === "win32" ? process.env["OneDrive"] : undefined;
    return ENGLISH.flatMap(([kind, name]) => {
        const named = xdg === undefined ? undefined : xdgFolder(xdg, kind, home);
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
    const seenKinds = new Set<Usual>();
    for (const [kind, path] of await usualFolders(home)) {
        if (seenKinds.has(kind)) {
            continue;
        }
        const real = await realPathOf(path);
        if (!usual.has(real) && (await isFolder(real))) {
            usual.set(real, kind);
            seenKinds.add(kind);
        }
    }
    const roots: ComputerPlace[] = [];
    for (const path of new Set(fence.roots)) {
        if (await isFolder(path)) {
            roots.push({ kind: path === realHome ? "home" : (usual.get(path) ?? "folder"), name: folderName(path), path });
        }
    }
    const rootPaths = new Set(roots.map((root) => root.path));
    const inside = [...usual].filter(([path]) => fence.allows(path) && !rootPaths.has(path));
    return [...roots, ...inside.map(([path, kind]) => ({ kind, name: folderName(path), path }))];
};
