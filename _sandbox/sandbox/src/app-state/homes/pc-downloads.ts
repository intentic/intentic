import { watch } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { errnoCode, errorMessage } from "@intentic/base/errors";
import { exec } from "@intentic/base/git";
import type { Logger } from "pino";
import type { MembersStore } from "../../auth/auth.js";
import { type MountEntry, mountAt, readMountinfo } from "../../netdisk/mountinfo.js";

/* THE DOWNLOADS OF THE PC THIS SANDBOX CAME WITH (2026-12-27, the owner's yes to seeing them here). Intentic OS mounts
 * its owner's Downloads folder into the one sandbox it brings (ic's os/policy/downloads.blood), and this puts it where
 * agents and apps look: `~/Downloads`. Outside the workspace on purpose: no version, backup, sync or copy of the sandbox
 * takes the person's files along, and no route that serves the workspace reaches them.
 *
 * Only while the owner is alone here. They said yes to their own agents, not to people they invite, so an invitation
 * takes the folder away before it counts, and covers the way in as well, which every process of the container could
 * otherwise read. It comes back once they are alone again. Somebody can also be in without this store: a roster written
 * elsewhere, or an organisation's admins. Both are followed as they change, and while they cannot be the folder stays away.
 *
 * What is made in it belongs to the person on the PC and not to root, whom they could not delete a folder of: the mount
 * maps the one to the other. A file system that cannot is given read-only. */

/** Where Intentic OS mounts it. */
export const PC_DOWNLOADS = "/run/intentic/pc-downloads";

const MOUNT_DEADLINE_MS = 20_000;

// What the cover calls itself in the mount table.
const COVER = "intentic-cover";

export interface PcDownloadsPorts {
    readonly mounts: () => Promise<readonly MountEntry[]>;
    readonly mount: (args: readonly string[]) => Promise<void>;
    readonly unmount: (target: string) => Promise<void>;
    readonly ownerOf: (path: string) => Promise<{ readonly uid: number; readonly gid: number }>;
}

const kernelPorts: PcDownloadsPorts = {
    mounts: readMountinfo,
    mount: async (args) => void (await exec("mount", [...args], { timeout: MOUNT_DEADLINE_MS })),
    unmount: async (target) => void (await exec("umount", ["-l", target], { timeout: MOUNT_DEADLINE_MS })),
    ownerOf: async (path) => stat(path),
};

export interface PcDownloads {
    /** The roster to use in place of the one given: somebody added finds the folder gone. */
    readonly members: MembersStore;
    /** Puts the folder in place, and keeps it right from then on; answers how to stop. Nothing where no PC gave one. */
    readonly start: () => Promise<() => void>;
}

export interface PcDownloadsInput {
    readonly home: string;
    readonly members: MembersStore;
    /** The files that say who is in this sandbox. */
    readonly rosters: readonly string[];
    /** Calls back whenever an organisation's policy, which says it too, is another. */
    readonly onPolicy: (listener: () => Promise<void>) => () => void;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly source?: string;
    readonly ports?: PcDownloadsPorts;
}

// Where it stands now, for what a turn is told; a folder that is not there is not spoken of.
let standing: string | undefined;
const followers = new Set<(at: string | undefined) => void>();
const stands = (at: string | undefined): void => {
    if (at !== standing) {
        standing = at;
        for (const hear of followers) {
            hear(at);
        }
    }
};

/** Where this sandbox has its PC's Downloads, while it has them. */
export const pcDownloadsAt = (): string | undefined => standing;

/** The same, told now and whenever it is another; answers how to stop. */
export const followPcDownloads = (hear: (at: string | undefined) => void): (() => void) => {
    followers.add(hear);
    hear(standing);
    return () => followers.delete(hear);
};

const isEmpty = async (dir: string): Promise<boolean> => {
    try {
        return (await readdir(dir)).length === 0;
    } catch (error) {
        if (errnoCode(error) === "ENOENT") {
            return true;
        }
        throw error;
    }
};

// Read with the person's own account in place of root's, or as it is where that is root's already.
const mapped = ({ uid, gid }: { readonly uid: number; readonly gid: number }): string =>
    uid === 0 ? "rw" : `X-mount.idmap=u:${uid}:0:1 g:${gid}:0:1`;

export const createPcDownloads = ({ home, members, rosters, onPolicy, logger, source = PC_DOWNLOADS, ports = kernelPorts }: PcDownloadsInput): PcDownloads => {
    const own = join(home, "Downloads");
    // Beside what this sandbox's own apps saved before, which a mount over it would hide.
    const spots = [own, join(own, "PC")];

    const place = async (): Promise<string> => {
        const spot = (await isEmpty(own)) ? own : join(own, "PC");
        await mkdir(spot, { recursive: true });
        try {
            await ports.mount(["--bind", "-o", mapped(await ports.ownerOf(source)), source, spot]);
        } catch (error) {
            logger.warn({ reason: errorMessage(error) }, "pc downloads: what is made here cannot be made the person's, so the folder is read-only");
            await ports.mount(["--bind", "-o", "ro", source, spot]);
        }
        return spot;
    };

    // Answers whether there is such a folder at all.
    const converge = async (alone: boolean): Promise<boolean> => {
        const mounts = await ports.mounts();
        const way = mountAt(mounts, source);
        if (way === undefined) {
            stands(undefined);
            return false;
        }
        const covered = way.source === COVER;
        const placed = spots.filter((spot) => mountAt(mounts, spot) !== undefined);
        if (alone) {
            if (covered) {
                await ports.unmount(source);
            }
            stands(placed[0] ?? (await place()));
            return true;
        }
        stands(undefined);
        for (const spot of placed) {
            await ports.unmount(spot);
        }
        if (!covered) {
            await ports.mount(["-t", "tmpfs", "-o", "ro,size=4k,mode=700", COVER, source]);
        }
        return true;
    };

    // One change of the mounts at a time, whatever became of the one before.
    let last: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
        const next = last.then(work, work);
        last = next.catch(() => undefined);
        return next;
    };
    let isBlind = false;
    // A roster that cannot be read may have anybody on it.
    const isAlone = async (): Promise<boolean> => {
        if (isBlind) {
            return false;
        }
        try {
            return (await members.list()).length === 0;
        } catch {
            return false;
        }
    };
    const look = (): Promise<boolean> => inTurn(async () => converge(await isAlone()));
    const lookQuietly = async (): Promise<boolean> => {
        try {
            return await look();
        } catch (error) {
            logger.warn({ err: error }, "pc downloads: the PC's Downloads folder could not be put in place");
            return true;
        }
    };

    const blind = async (error: unknown): Promise<void> => {
        logger.warn({ err: error }, "pc downloads: who is in this sandbox cannot be followed, so the PC's Downloads folder is kept from it");
        isBlind = true;
        await lookQuietly();
    };
    // By their directories, since a write puts a new file in the old one's place.
    const follow = async (): Promise<() => void> => {
        const stops = [onPolicy(async () => void (await lookQuietly()))];
        const names = new Set(rosters.map((file) => basename(file)));
        try {
            for (const dir of new Set(rosters.map((file) => dirname(file)))) {
                await mkdir(dir, { recursive: true });
                const watcher = watch(dir, { persistent: false }, (_event, changed) => {
                    if (changed === null || names.has(changed)) {
                        void lookQuietly();
                    }
                });
                watcher.on("error", (error) => {
                    watcher.close();
                    void blind(error);
                });
                stops.push(() => watcher.close());
            }
        } catch (error) {
            await blind(error);
        }
        // For what changed before it was followed.
        await lookQuietly();
        return () => {
            for (const stop of stops) {
                stop();
            }
        };
    };

    return {
        members: {
            list: () => members.list(),
            add: async (email, grant, base) => {
                // Gone before they are let in; a folder that cannot be taken away lets nobody in.
                await inTurn(() => converge(false));
                try {
                    await members.add(email, grant, base);
                } finally {
                    await lookQuietly();
                }
            },
            remove: async (email) => {
                await members.remove(email);
                await lookQuietly();
            },
        },
        start: async () => {
            if (!(await lookQuietly())) {
                return () => undefined;
            }
            logger.info({ at: standing }, standing === undefined ? "pc downloads: kept from this sandbox while others are in it" : "pc downloads: the PC's Downloads folder is here");
            return follow();
        },
    };
};
