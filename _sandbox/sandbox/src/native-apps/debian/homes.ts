import { cp, lstat, mkdir, readlink, rename, rm, stat, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";

/* WHAT AN APP KEEPS OF ITS USER, KEPT ACROSS REBUILDS (2026-12-27). The home folder is the container's, so every update
   of the sandbox would sign its owner out of Discord. The folders the catalog names for an app (`keeps`) live in the
   workspace's machine-local state instead, linked from the home folder, and are put there just before the app starts:

     ~/.config/discord  ->  /work/.intentic/local/apps/.config/discord

   A folder the app made before it was linked is moved there once. Where both hold something, the home folder's is what
   the app has been using in this container, and it is left alone rather than one of the two being thrown away. */

export interface AppHomes {
    readonly home: string;
    // The folder in the workspace's machine-local state that holds them.
    readonly kept: string;
}

// Chromium's mark that a profile is open, naming the container by its host name: after a rebuild it names one that is
// gone, and the app would take its own profile for one open on another computer and end without a word.
const OPEN_MARKS = ["SingletonLock", "SingletonCookie", "SingletonSocket"];

const infoOf = (path: string) => lstat(path).catch(undefinedIfMissing);

// A folder moved across file systems: copied beside its place and renamed into it, so a copy cut short is never taken
// for the whole. A socket or a pipe is some ended process's, and cannot be copied.
const moveFolder = async (from: string, to: string): Promise<void> => {
    const arriving = `${to}.moving`;
    await rm(arriving, { recursive: true, force: true });
    await cp(from, arriving, {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        filter: async (path) => {
            const info = await infoOf(path);
            return info !== undefined && !info.isSocket() && !info.isFIFO();
        },
    });
    await rename(arriving, to);
    await rm(from, { recursive: true, force: true });
};

const keepFolder = async ({ home, kept }: AppHomes, folder: string): Promise<void> => {
    const at = join(home, folder);
    const to = join(kept, folder);
    const here = await infoOf(at);
    if (here?.isSymbolicLink() === true) {
        if ((await readlink(at)) === to) {
            await mkdir(to, { recursive: true, mode: 0o700 });
        }
        return;
    }
    const held = await stat(to).catch(undefinedIfMissing);
    if (here !== undefined && (!here.isDirectory() || held !== undefined)) {
        return;
    }
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    if (here !== undefined) {
        await moveFolder(at, to);
    }
    await mkdir(to, { recursive: true, mode: 0o700 });
    await mkdir(dirname(at), { recursive: true });
    await symlink(to, at);
};

/** Links an app's folders to where a rebuild keeps them, before it starts. Only while it is not running. */
export const keepFolders = async (homes: AppHomes, folders: readonly string[]): Promise<void> => {
    for (const folder of folders) {
        await keepFolder(homes, folder);
        await Promise.all(OPEN_MARKS.map((mark) => rm(join(homes.home, folder, mark), { force: true })));
    }
};
