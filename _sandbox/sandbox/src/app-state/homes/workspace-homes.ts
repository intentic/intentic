import { lstat, mkdir, readdir, readlink, rename, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";
import type { Logger } from "pino";
import { walkRoot } from "../app-state-tree.js";
import { steadyCopy } from "../steady-copy.js";
import { appHomesDir, type HomeFolder } from "./home-folders.js";

/* WHAT AN EARLIER BUILD KEPT IN THE WORKSPACE (2026-12-27). It linked single folders of the apps it had a listing for out
 * of the home, `~/.config/discord -> /work/.intentic/local/apps/.config/discord`. The app homes hold every app's folders,
 * so what is there moves in with them, once. Where an app has a folder in both, the one it wrote to last is the one its
 * owner was using, and the other goes aside, never away. */

const infoOf = (path: string) => lstat(path).catch(undefinedIfMissing);

const isFolder = async (path: string): Promise<boolean> => (await infoOf(path))?.isDirectory() === true;

const entriesOf = async (dir: string) => ((await isFolder(dir)) ? await readdir(dir, { withFileTypes: true }) : []);

const rootOf = (path: string) => ({ id: "kept", path, about: "An app's folder" });

// When an app last wrote in a folder, its caches aside; undefined where it holds nothing.
const lastWrite = async (dir: string): Promise<number | undefined> => {
    const files = (await walkRoot(rootOf(dir))).filter(({ kind }) => kind !== "dir");
    return files.length === 0 ? undefined : files.reduce((latest, { mtimeMs }) => Math.max(latest, mtimeMs), 0);
};

// Across volumes: beside its place first, so a copy cut short is never taken for the whole.
const bring = async (from: string, arriving: string): Promise<void> => {
    await rm(arriving, { recursive: true, force: true });
    await mkdir(arriving, { recursive: true, mode: 0o700 });
    await steadyCopy(rootOf(from), arriving, new AbortController().signal);
};

// A folder's contents rather than the folder: the kernel has some of these mounted over the home.
const moveInside = async (from: string, to: string): Promise<void> => {
    await mkdir(to, { recursive: true, mode: 0o700 });
    for (const name of await readdir(from)) {
        await rename(join(from, name), join(to, name));
    }
};

const freeName = async (path: string): Promise<string> => ((await infoOf(path)) === undefined ? path : freeName(`${path}.older`));

interface Moving {
    // In the workspace, on the volume, and where the older of two goes.
    readonly from: string;
    readonly to: string;
    readonly aside: string;
}

type Moved = "moved" | "newer" | "older" | "empty";

const moveOne = async ({ from, to, aside }: Moving, arriving: string): Promise<Moved> => {
    // The link an app-state snapshot brought along, which would point at nothing in a moment.
    if ((await infoOf(to))?.isSymbolicLink() === true) {
        await rm(to);
    }
    const [there, here] = await Promise.all([lastWrite(from), lastWrite(to)]);
    if (there !== undefined) {
        await bring(from, arriving);
        // The same moment in both is a move cut short: what is in the workspace is whole.
        if (here !== undefined && here > there) {
            await moveInside(arriving, await freeName(aside));
        } else {
            if (here !== undefined) {
                await moveInside(to, await freeName(aside));
            }
            await moveInside(arriving, to);
        }
        await rmdir(arriving);
    }
    await rm(from, { recursive: true, force: true });
    return there === undefined ? "empty" : here === undefined ? "moved" : here > there ? "older" : "newer";
};

const isGoneOrInUse = (error: unknown): undefined => {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST", "ENOTDIR"].includes(errnoCode(error) ?? "")) {
        throw error;
    }
    return undefined;
};

export interface WorkspaceHomesInput {
    readonly historyRoot: string;
    // `.intentic/local/apps`, which mirrors the home folder.
    readonly kept: string;
    readonly folders: readonly HomeFolder[];
    readonly logger: Pick<Logger, "info">;
}

/** Moves the app folders an earlier build kept in the workspace onto the volume. No app may be running. */
export const takeOverKept = async ({ historyRoot, kept, folders, logger }: WorkspaceHomesInput): Promise<void> => {
    const volume = appHomesDir(historyRoot);
    const moved: Record<string, Moved> = {};
    const failures: unknown[] = [];
    for (const folder of folders) {
        const from = join(kept, folder.path);
        const inside = (await entriesOf(from)).filter((entry) => entry.isDirectory() && !folder.programs.includes(entry.name));
        const units = folder.oneApp !== true ? inside.map(({ name }) => name) : (await isFolder(from)) ? [""] : [];
        for (const name of units) {
            const unit = { from: join(from, name), to: join(volume, folder.id, name), aside: join(volume, ".aside", folder.id, name) };
            try {
                moved[join(folder.path, name)] = await moveOne(unit, join(volume, ".arriving"));
            } catch (error) {
                failures.push(error);
            }
        }
        // A link whose folder is not there any more: an app cannot even make its folder behind one.
        for (const link of (await entriesOf(join(volume, folder.id))).filter((entry) => entry.isSymbolicLink())) {
            const at = join(volume, folder.id, link.name);
            const target = await readlink(at);
            if (target.startsWith(`${kept}/`) && (await infoOf(target)) === undefined) {
                await rm(at);
            }
        }
        await rmdir(from).catch(isGoneOrInUse);
        await rmdir(dirname(from)).catch(isGoneOrInUse);
    }
    await rmdir(kept).catch(isGoneOrInUse);
    if (Object.keys(moved).length > 0) {
        logger.info({ folders: moved }, "app homes: the app folders an earlier build kept in the workspace are with the others now");
    }
    if (failures.length > 0) {
        throw new AggregateError(failures, "Some app folders could not be moved out of the workspace");
    }
};
