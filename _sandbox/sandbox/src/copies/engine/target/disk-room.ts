import { stat, statfs } from "node:fs/promises";
import { sizeLabel } from "@intentic/base/format";

// ROOM ON THE DISK WHAT IS COPIED LANDS ON: asked for before anything of an item is fetched, and again as it comes, since
// everything else here writes to the same disk. A copy never takes the last of it: a sandbox with a full disk stops
// working altogether, and a copy can be made smaller.

export class DiskFullError extends Error {
    constructor(needs?: number, free?: number) {
        super(
            needs === undefined || free === undefined
                ? "This sandbox's disk is full."
                : `There is not enough room here: it needs ${sizeLabel(needs)}, and ${sizeLabel(Math.max(free, 0))} can be used.`,
        );
        this.name = "DiskFullError";
    }
}

// What a file system takes for a file beyond its bytes: at least one block each.
const BLOCK = 4096;
export const onDiskBytes = (size: number): number => Math.max(1, Math.ceil(size / BLOCK)) * BLOCK;

export interface VolumeRoom {
    readonly free: number;
    readonly total: number;
}

export interface Claim {
    // Some of what was claimed is on the disk now, and no longer has to be kept for.
    readonly landed: (bytes: number) => void;
    readonly release: () => void;
}

export interface DiskRoom {
    // What copies may use on the volume a path is on, less what is claimed already.
    readonly usable: (path: string) => Promise<number>;
    readonly claim: (path: string, bytes: number) => Promise<Claim>;
    // Throws once other writers took what was meant to stay free.
    readonly check: (path: string) => Promise<void>;
}

const KEPT_BYTES = 2 * 1024 ** 3;
const KEPT_SHARE = 0.05;

const roomAt = async (path: string): Promise<VolumeRoom> => {
    const { bavail, blocks, bsize } = await statfs(path);
    return { free: bavail * bsize, total: blocks * bsize };
};

export const diskRoom = (read: (path: string) => Promise<VolumeRoom> = roomAt): DiskRoom => {
    // By device: the workspace and the history volume are often one disk under two names.
    const claimed = new Map<number, number>();
    const deviceOf = async (path: string): Promise<number> => (await stat(path)).dev;
    const left = async (path: string): Promise<number> => {
        const { free, total } = await read(path);
        return free - Math.min(KEPT_BYTES, total * KEPT_SHARE);
    };
    const usable = async (path: string): Promise<number> => (await left(path)) - (claimed.get(await deviceOf(path)) ?? 0);
    return {
        usable,
        claim: async (path, bytes) => {
            const [device, free] = [await deviceOf(path), await usable(path)];
            if (bytes > free) {
                throw new DiskFullError(bytes, free);
            }
            let holds = bytes;
            claimed.set(device, (claimed.get(device) ?? 0) + bytes);
            const give = (some: number): void => {
                const now = Math.min(some, holds);
                holds -= now;
                claimed.set(device, Math.max(0, (claimed.get(device) ?? 0) - now));
            };
            return { landed: give, release: () => give(holds) };
        },
        check: async (path) => {
            if ((await left(path)) < 0) {
                throw new DiskFullError();
            }
        },
    };
};
