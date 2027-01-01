import { realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import type { FleetSys } from "../sys.js";

/* WHICH SLOTS SOMEONE ELSE HOLDS, read without touching a lock: trying one would take it from a job for that instant.
   Two readings, joined. /proc/locks names every flock by device and inode, but outside the host's first pid namespace
   (a WSL distro, omen) it leaves out a lock whose taker has exited, and test-memory-pool.mjs takes its locks with
   flock(1), which exits at once. /proc/<pid>/fdinfo/<fd> still shows such a lock on the descriptor that carries it, so
   the open slot files of every process this one can see are read too. Neither sees a process of another pid namespace
   holding the file open (a job in a Docker Desktop container on omen). */

// A slot file as /proc/locks names it: "major:minor:inode", the device numbers in decimal.
export type FileKey = string;

const fileKey = (major: number, minor: number, inode: bigint | string): FileKey => `${major}:${minor}:${inode}`;

// The kernel's split of a stat dev_t into major and minor (new_decode_dev), on bigints since a dev_t is 64 bits.
const decodeDev = (dev: bigint) => ({
    major: Number(((dev >> 8n) & 0xfffn) | ((dev >> 32n) & ~0xfffn)),
    minor: Number((dev & 0xffn) | ((dev >> 12n) & ~0xffn)),
});

// The files of slots 1..total by their key, for those that exist.
export const slotFileKeys = async (dir: string, total: number): Promise<Map<FileKey, number>> => {
    const slots = Array.from({ length: total }, (_, index) => index + 1);
    const read = await Promise.all(
        slots.map(async (slot) => {
            try {
                const info = await stat(join(dir, `slot-${slot}`), { bigint: true });
                const { major, minor } = decodeDev(info.dev);
                return [fileKey(major, minor, info.ino), slot] as const;
            } catch {
                // a slot file nobody has made yet is a slot nobody holds
                return undefined;
            }
        }),
    );
    const keys = new Map<FileKey, number>();
    for (const entry of read) {
        if (entry !== undefined) {
            keys.set(entry[0], entry[1]);
        }
    }
    return keys;
};

// The files /proc/locks says carry a flock now. A waiter's line ("1: -> FLOCK …") is a lock not yet had, so it is left out.
export const flockedFiles = (procLocks: string): Set<FileKey> => {
    const files = new Set<FileKey>();
    for (const line of procLocks.split("\n")) {
        const match = /^\d+:\s+FLOCK\s+\S+\s+\S+\s+-?\d+\s+([0-9a-f]+):([0-9a-f]+):(\d+)\s/iu.exec(line);
        if (match?.[1] !== undefined && match[2] !== undefined && match[3] !== undefined) {
            files.add(fileKey(Number.parseInt(match[1], 16), Number.parseInt(match[2], 16), match[3]));
        }
    }
    return files;
};

// Whether an fdinfo says its descriptor carries a flock.
const fdinfoFlocked = (fdinfo: string): boolean => /^lock:\s+\d+:\s+FLOCK\s/mu.test(fdinfo);

const fdsOf = async (sys: FleetSys, pid: string): Promise<string[]> => (await sys.list(`/proc/${pid}/fd`)) ?? [];

const PID_BATCH = 32;

// The slots some process this one can see holds a flock on through an open descriptor. Batches PIDs concurrently and
// stops early once every existing slot file is accounted for.
const fdinfoSlots = async (
    sys: FleetSys,
    slotPaths: ReadonlyMap<string, number>,
    alreadyLocked: ReadonlySet<number>,
): Promise<Set<number>> => {
    const slots = new Set<number>(alreadyLocked);
    if (slotPaths.size === 0 || slots.size >= slotPaths.size) {
        return slots;
    }
    const pids = ((await sys.list("/proc")) ?? []).filter((name) => /^\d+$/u.test(name));
    for (let at = 0; at < pids.length && slots.size < slotPaths.size; at += PID_BATCH) {
        const batch = pids.slice(at, at + PID_BATCH);
        await Promise.all(
            batch.map(async (pid) => {
                const fds = await fdsOf(sys, pid);
                if (fds.length === 0) {
                    return;
                }
                const links = await Promise.all(fds.map(async (fd) => ({ fd, target: await sys.readLink(`/proc/${pid}/fd/${fd}`) })));
                for (const { fd, target } of links) {
                    const slot = target === undefined ? undefined : slotPaths.get(target);
                    if (slot !== undefined && !slots.has(slot) && fdinfoFlocked((await sys.readText(`/proc/${pid}/fdinfo/${fd}`)) ?? "")) {
                        slots.add(slot);
                    }
                }
            }),
        );
    }
    return slots;
};

// The slots held now by anyone, this service's own children included: the caller takes those out.
export const lockedSlots = async (sys: FleetSys, dir: string, total: number): Promise<Set<number>> => {
    const keys = await slotFileKeys(dir, total);
    const locked = new Set<number>();
    if (keys.size === 0) {
        // No slot files exist on disk yet, so no process can hold an open lock on one.
        return locked;
    }
    for (const key of flockedFiles((await sys.readText("/proc/locks")) ?? "")) {
        const slot = keys.get(key);
        if (slot !== undefined) {
            locked.add(slot);
        }
    }
    if (locked.size >= keys.size) {
        return locked;
    }
    // A descriptor's link names the file by its real path, so a slot folder reached through a symlink is resolved first.
    const real = await realpath(dir).catch(() => dir);
    // Only check slot files that actually exist on disk and are not already known locked.
    const paths = new Map<string, number>();
    for (const slot of keys.values()) {
        if (!locked.has(slot)) {
            paths.set(join(real, `slot-${slot}`), slot);
        }
    }
    return await fdinfoSlots(sys, paths, locked);
};
