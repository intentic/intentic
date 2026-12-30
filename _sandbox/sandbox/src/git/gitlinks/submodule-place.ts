import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { isInside } from "@intentic/base/contained";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import type { GitRunner } from "@intentic/base/git";
import { commonDirOf, gitDirOf } from "../../store/git/git-dir.js";
import { submoduleNames } from "./gitlinks.js";

// WHERE THE MAIN CHECKOUT KEEPS EACH OF ITS SUBMODULES: one repository apiece, whatever stands in the folder. Behind the
// folder where it is checked out there; else under the repository's own `modules/<name>`, where git itself puts one and looks for one.
// A submodule only a conversation has so far is kept there too, so it is in place when it lands.

/** A checkout and the repository behind it. The folder may not stand, and the repository may not have been made yet. */
export interface MainSide {
    readonly dir: string;
    readonly store: string;
}

/** Whether a name a repository's own files give is a plain path below wherever it is joined to, and no argument. */
export const isPlaceName = (name: string): boolean =>
    name !== "" && name.length <= 1024 && !name.startsWith("-") && !name.includes("\\") && !/[\0-\x1f]/u.test(name) && name.split("/").every((part) => part !== "" && part !== "." && part !== "..");

// Whether `path` in the checkout is a place in the checkout: a turn may have put a link where a folder on the way was.
export const standsInside = async (checkout: string, path: string): Promise<boolean> => {
    const target = join(checkout, path);
    if ((await lstat(target).catch(undefinedIfMissing))?.isSymbolicLink() === true) {
        return false;
    }
    let above = dirname(target);
    while (!(await pathExists(above)) && above !== dirname(above)) {
        above = dirname(above);
    }
    return isInside(await realpath(checkout), join(await realpath(above), "x"));
};

export const isStore = (store: string): Promise<boolean> => pathExists(join(store, "HEAD"));

/** A checkout that stands, with its repository; undefined where it is none. */
export const mainSideOf = async (dir: string): Promise<MainSide | undefined> => {
    const gitDir = await gitDirOf(dir);
    return gitDir === undefined ? undefined : { dir, store: await commonDirOf(gitDir) };
};

// A submodule the conversation moved to another folder is the one main has under that name.
const movedFrom = async (main: MainSide, name: string, git: GitRunner): Promise<string | undefined> => {
    if (!(await pathExists(join(main.dir, ".gitmodules"))) || (await gitDirOf(main.dir)) === undefined) {
        return undefined;
    }
    const [path] = [...(await submoduleNames(main.dir, git))].find(([, each]) => each === name) ?? [];
    return path === undefined ? undefined : (await mainSideOf(join(main.dir, path)))?.store;
};

/** Has a repository name no folder as its checkout. Git cannot run in one that names a folder which is gone. */
export const withoutWorktree = async (gitDir: string, git: GitRunner): Promise<void> => {
    if (!/^\s*worktree\b/imu.test((await readFile(join(gitDir, "config"), "utf8").catch(undefinedIfMissing)) ?? "")) {
        return;
    }
    // From no repository at all: one around it may be in the same state. Exit 5 is a config that sets none.
    await git("/", ["config", "-f", join(gitDir, "config"), "--unset-all", "core.worktree"]).catch((error: unknown) => {
        if ((error as { code?: unknown }).code !== 5) {
            throw error;
        }
    });
};

/**
 * The submodule `main` has, or would have, under `name`, at `path`; undefined where the name can be no place. Without a
 * path, at the one main declares it at.
 */
export const childOf = async (main: MainSide, path: string | undefined, name: string, git: GitRunner): Promise<MainSide | undefined> => {
    const dir = join(main.dir, path ?? name);
    const standing = path === undefined ? undefined : await mainSideOf(dir);
    if (standing !== undefined) {
        return standing;
    }
    const moved = await movedFrom(main, name, git);
    if (moved !== undefined) {
        return { dir, store: moved };
    }
    if (!isPlaceName(name)) {
        return undefined;
    }
    const store = join(main.store, "modules", name);
    // Checked out in no folder now, whatever it was when somebody deleted that.
    await withoutWorktree(store, git);
    return { dir, store };
};

// Written in a store made here, which nothing but conversations' refs may ever have led to: dropped with the last of them.
const KEPT_ONLY = "intentic-kept";
/** When such a store was made; for any other one, never. */
export const keptOnlySince = async (store: string): Promise<number> => (await stat(join(store, KEPT_ONLY)).catch(undefinedIfMissing))?.mtimeMs ?? Number.POSITIVE_INFINITY;
/** Said once a store is a checkout's in the main tree: from then on it is the repository's own. */
export const nowMains = (store: string): Promise<void> => rm(join(store, KEPT_ONLY), { force: true });

// What `git init` must be told so one repository's objects and refs fit another; what an older git does not know, it repeats.
export const formatOf = async (dir: string, git: GitRunner): Promise<string[]> => {
    const { stdout } = await git(dir, ["rev-parse", "--show-object-format", "--show-ref-format"]);
    const [objects = "", refs = ""] = stdout.trim().split("\n");
    return [...(/^sha\d+$/u.test(objects) ? [`--object-format=${objects}`] : []), ...(/^(?:files|reftable)$/u.test(refs) ? [`--ref-format=${refs}`] : [])];
};

/** Whether a submodule of this name can be given a place: by git's own rule never one inside another's git dir, nor one around it. */
export const isFreePlace = async (main: MainSide, name: string): Promise<boolean> => {
    if (!isPlaceName(name)) {
        return false;
    }
    const modules = join(main.store, "modules");
    const store = join(modules, name);
    for (let above = dirname(store); above !== modules && above !== dirname(above); above = dirname(above)) {
        if (await isStore(above)) {
            return false;
        }
    }
    return !(await pathExists(store));
};

/**
 * Makes the repository a submodule is kept in where there is none yet, empty, of the format of the one at `like`. `from` is a
 * copy of the submodule, whose server's address it takes over.
 */
export const makeStore = async (main: MainSide, { store }: MainSide, { like, from }: { readonly like: string; readonly from?: string }, git: GitRunner): Promise<void> => {
    if (await isStore(store)) {
        return;
    }
    if (!(await isFreePlace(main, relative(join(main.store, "modules"), store)))) {
        throw new Error(`${store} is another submodule's place`);
    }
    const making = join(main.store, `intentic-making-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    try {
        await mkdir(making);
        await git(making, ["init", "-q", "--bare", "--template=", ...(await formatOf(like, git)), making]);
        // git refuses to check one out while it says it is bare.
        await git(making, ["config", "core.bare", "false"]);
        // a repository the turn made with `git init` has no address, and needs none until somebody gives it one.
        const url = from === undefined ? undefined : (await git(from, ["config", "--get", "remote.origin.url"]).catch(() => undefined))?.stdout.trim();
        if (url !== undefined && url !== "" && !url.startsWith("-")) {
            await git(making, ["config", "remote.origin.url", url]);
        }
        await git(making, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
        await writeFile(join(making, KEPT_ONLY), "");
        await mkdir(dirname(store), { recursive: true });
        await rename(making, store);
    } catch (error) {
        // Another conversation that has the same submodule was first.
        if (!["EEXIST", "ENOTEMPTY"].includes(errnoCode(error) ?? "") || !(await isStore(store))) {
            throw error;
        }
    } finally {
        await rm(making, { recursive: true, force: true });
    }
};
