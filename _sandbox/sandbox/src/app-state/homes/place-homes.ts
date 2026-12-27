import { lstat, mkdir, mkdtemp, readlink, rename, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errnoCode, errorMessage } from "@intentic/base/errors";
import { exec } from "@intentic/base/git";
import { readMountinfo } from "../../netdisk/mountinfo.js";
import { fstabOf, type MountEntry } from "../../system/fstab.js";
import { type HomeFolder, homePath } from "./home-folders.js";

/* PUTTING THE APPS' FOLDERS ON THE HISTORY VOLUME (2026-12-27). The folders themselves live there, rather than being put
 * back from a copy at each boot: nothing is copied, nothing written in the last hour is lost however the container ends,
 * and SQLite and file locks work as on any disk (it is one). Sockets and single-instance locks, which name a process of
 * the container that made them, are the exception and are cleared (fill-homes.ts).
 *
 * MOUNTED where the container may mount (CAP_SYS_ADMIN, which every sandbox is given): the volume's folder is bound over
 * the home's, so every path reads as it always did, to an app, to the jail a turn runs in (which binds and masks folders
 * of the home) and to a tool that refuses links. The daemon makes the mounts itself, so a container an older `ic` made
 * needs nothing new.
 * LINKED where the kernel refuses (docker's AppArmor profile, on Ubuntu and Debian hosts): the home's folder becomes a
 * link to the volume's. A turn's jail needs the same right to mount, so there is none here for a link to break.
 * A sandbox moved between the two is changed over at its next start. */

const MOUNT_DEADLINE_MS = 20_000;

// The container's own copy of a folder, in the home beside it: bound there under a mount, moved there for a link. Two
// names, so a mount point left empty by a container that once could mount never passes for a folder that was moved.
const ASIDE = ".intentic-homes";
const boundAside = (home: string, id: string): string => join(home, ASIDE, "mounted", id);
const movedAside = (home: string, id: string): string => join(home, ASIDE, "moved", id);

export type HomesHow = "mounted" | "linked";

export interface PlacedHomes {
    readonly how: HomesHow;
    // Where the container's own copy of a folder is now: what its image baked there, and its tools' folders.
    readonly containers: (id: string) => string;
}

export interface PlaceInput {
    readonly home: string;
    // `app-homes/` on the history volume.
    readonly volume: string;
    readonly folders: readonly HomeFolder[];
}

export interface PlacePorts {
    // Mounts an fstab's binds in order; rejects when any of them is refused.
    readonly mount: (fstab: string) => Promise<void>;
    readonly unmount: (target: string) => Promise<void>;
    readonly mountPoints: () => Promise<ReadonlySet<string>>;
}

const mountAll = async (fstab: string): Promise<void> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-homes-"));
    try {
        const file = join(dir, "fstab");
        await writeFile(file, fstab, { mode: 0o600 });
        await exec("mount", ["-a", "--fstab", file], { timeout: MOUNT_DEADLINE_MS });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
};

const kernelPorts: PlacePorts = {
    mount: mountAll,
    unmount: async (target) => void (await exec("umount", ["-l", target], { timeout: MOUNT_DEADLINE_MS })),
    mountPoints: async () => new Set((await readMountinfo()).map((entry) => entry.mountPoint)),
};

type Standing = "dir" | "link" | "none" | "other";

const standingAt = async (path: string): Promise<Standing> => {
    try {
        const stat = await lstat(path);
        return stat.isDirectory() ? "dir" : stat.isSymbolicLink() ? "link" : "other";
    } catch (error) {
        if (errnoCode(error) === "ENOENT") {
            return "none";
        }
        throw error;
    }
};

const ensureDir = async (path: string): Promise<void> => void (await mkdir(path, { recursive: true, mode: 0o700 }));

// A folder at `path`, in place of the link the other way of placing left there.
const dirNotLink = async (path: string): Promise<void> => {
    if ((await standingAt(path)) === "link") {
        await rm(path);
    }
    await ensureDir(path);
};

const bind = (source: string, target: string): MountEntry => ({ source, target, type: "none", options: "bind" });

// The home's folder itself, whichever way it was placed before: a link gives way to what was moved aside for it.
const homeFolderBack = async (home: string, folder: HomeFolder): Promise<void> => {
    const at = homePath(home, folder);
    if ((await standingAt(at)) === "link") {
        await rm(at);
        const moved = movedAside(home, folder.id);
        if ((await standingAt(moved)) === "dir") {
            await rename(moved, at);
        }
    }
    await mkdir(at, { recursive: true });
};

const mountHomes = async ({ home, volume, folders }: PlaceInput, ports: PlacePorts): Promise<void> => {
    const standing = await ports.mountPoints();
    const entries: MountEntry[] = [];
    for (const folder of folders) {
        const at = homePath(home, folder);
        // The daemon started again in a container that has them.
        if (standing.has(at)) {
            continue;
        }
        const onVolume = join(volume, folder.id);
        const aside = boundAside(home, folder.id);
        await Promise.all([homeFolderBack(home, folder), ensureDir(onVolume), ensureDir(aside)]);
        // A mount point on each side, made even for a tool that is not installed: one installed later still writes to the
        // container rather than to the volume.
        await Promise.all(folder.programs.flatMap((name) => [mkdir(join(at, name), { recursive: true }), dirNotLink(join(onVolume, name))]));
        entries.push(bind(at, aside), bind(onVolume, at), ...folder.programs.map((name) => bind(join(aside, name), join(at, name))));
    }
    const missing = entries.filter((entry) => !standing.has(entry.target));
    if (missing.length === 0) {
        return;
    }
    try {
        await ports.mount(fstabOf(missing));
    } catch (error) {
        // All or none: what did mount goes again, so the links below stand on the container's own folders.
        const made = await ports.mountPoints();
        for (const { target } of missing.toReversed()) {
            if (made.has(target) && !standing.has(target)) {
                await ports.unmount(target);
            }
        }
        throw error;
    }
};

const copyWhole = async (from: string, to: string): Promise<void> => {
    await rm(to, { recursive: true, force: true });
    await exec("cp", ["-a", "--reflink=auto", "--", from, to]);
};

// Out of the way, though a copy of it is already aside: what a start cut short left, or a folder somebody made in place
// of the link, which is kept. Only a folder of the image's cannot be renamed (overlayfs), and that one was copied whole.
const setAsideAgain = async (at: string, moved: string): Promise<void> => {
    try {
        await rename(at, `${moved}.replaced-${Date.now()}`);
    } catch (error) {
        if (errnoCode(error) !== "EXDEV") {
            throw error;
        }
        await rm(at, { recursive: true, force: true });
    }
};

// The home's folder, moved aside and answered for by a link. Copied rather than renamed, for overlayfs again, and whole
// under its own name before the original goes, so a crash on the way loses nothing.
const linkHome = async (home: string, volume: string, folder: HomeFolder): Promise<void> => {
    const at = homePath(home, folder);
    const onVolume = join(volume, folder.id);
    const moved = movedAside(home, folder.id);
    await ensureDir(onVolume);
    if ((await standingAt(at)) !== "link") {
        await mkdir(at, { recursive: true });
        await ensureDir(join(moved, ".."));
        if ((await standingAt(moved)) === "none") {
            const staging = `${moved}.copying`;
            await copyWhole(at, staging);
            await rename(staging, moved);
            await rm(at, { recursive: true, force: true });
        } else {
            await setAsideAgain(at, moved);
        }
        await symlink(onVolume, at);
    } else if ((await readlink(at)) !== onVolume) {
        await rm(at);
        await symlink(onVolume, at);
    }
    await Promise.all(
        folder.programs.map(async (name) => {
            const target = join(moved, name);
            const link = join(onVolume, name);
            await mkdir(target, { recursive: true });
            // The mount point the other way of placing left, which nothing was ever written to.
            await rmdir(link).catch(() => undefined);
            const now = await standingAt(link);
            if (now === "link" && (await readlink(link)) !== target) {
                await rm(link);
            }
            if ((await standingAt(link)) === "none") {
                await symlink(target, link);
            }
        }),
    );
};

/** Puts `folders` on the volume, by a mount or else by links, and says which. Run at every start; what stands is left. */
export const placeHomes = async (input: PlaceInput, ports: PlacePorts = kernelPorts): Promise<PlacedHomes & { readonly refused?: string }> => {
    await ensureDir(input.volume);
    try {
        await mountHomes(input, ports);
        return { how: "mounted", containers: (id) => boundAside(input.home, id) };
    } catch (error) {
        for (const folder of input.folders) {
            await linkHome(input.home, input.volume, folder);
        }
        // The first refusal; the rest say the same of each folder.
        const refused =
            errorMessage(error)
                .split("\n")
                .find((line) => line.startsWith("mount:")) ?? errorMessage(error);
        return { how: "linked", containers: (id) => movedAside(input.home, id), refused };
    }
};
