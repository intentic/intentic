import { readFile, stat } from "node:fs/promises";
import { probe } from "../media/display-command.js";

/* AN X SERVER'S SCREEN OUTLIVES IT (2026-12-21). `-shmem` keeps the screen in a System V segment, 35 MB at castd's size,
   and Xvfb never removes it, not even on a clean SIGTERM: the kernel keeps such a segment until someone does, or the
   container goes. A day of browsers opening and closing left 364 of them on rog, 8.0 GB resident and 3.6 GB of a 4 GB
   swap, in no process's memory and so on nobody's card. So a server's segment is marked for removal once it is up: Linux
   frees it with the last process attached to it, however that ends, and castd still attaches it by id meanwhile. */

const SEGMENTS = "/proc/sysvipc/shm";
const IPCRM = "/usr/bin/ipcrm";

export interface Segment {
    readonly id: number;
    readonly key: number;
    readonly mode: number;
    readonly bytes: number;
    // The pid that made it; 0 where that is outside this pid namespace.
    readonly creator: number;
    readonly attached: number;
}

/** The kernel's table of System V shared memory: a heading, then `key shmid perms size cpid lpid nattch …`, perms in octal. */
export const segmentsIn = (table: string): Segment[] =>
    table
        .split("\n")
        .slice(1)
        .map((line) => line.trim().split(/\s+/u))
        .filter((fields) => fields.length >= 7)
        .map(([key, id, mode, bytes, creator, , attached]) => ({
            id: Number(id),
            key: Number(key),
            mode: Number.parseInt(mode ?? "", 8),
            bytes: Number(bytes),
            creator: Number(creator),
            attached: Number(attached),
        }));

// What Xvfb writes before the pixels, at four bytes each: an XWD header with its window name, and 256 colours.
const XVFB_HEADER_BYTES = 160 + 256 * 12;
// Xvfb's own: private, and open to every user.
const XVFB_MODE = 0o777;

const isScreenCandidate = ({ key, mode, bytes, creator, attached }: Segment): boolean =>
    key === 0 &&
    mode === XVFB_MODE &&
    bytes > XVFB_HEADER_BYTES &&
    (bytes - XVFB_HEADER_BYTES) % 4 === 0 &&
    attached === 0 &&
    creator > 0;

/** The segments that are screens of X servers no longer running: Xvfb's in every way it can be told by, with no process
 *  attached and the one that made it gone. A server between making its segment and attaching it is alive, so is not here. */
export const screensLeft = (segments: readonly Segment[], alive: ReadonlySet<number>): Segment[] =>
    segments.filter((segment) => isScreenCandidate(segment) && !alive.has(segment.creator));

// a kernel without System V shared memory has no table, and no segment to free.
export const segmentsNow = (): Promise<Segment[]> => readFile(SEGMENTS, "utf8").then(segmentsIn, () => []);

// no /proc entry is the answer, the process is gone.
const running = (pid: number): Promise<boolean> => stat(`/proc/${pid}`).then(() => true, () => false);

const remove = async (segments: readonly Segment[]): Promise<void> => {
    if (segments.length > 0) {
        await probe([IPCRM, ...segments.flatMap(({ id }) => ["-m", String(id)])]);
    }
};

/** Has the kernel free the screen of the X server `pid` with it, however it ends. */
export const freeWithServer = async (pid: number): Promise<void> => remove((await segmentsNow()).filter(({ creator }) => creator === pid));

/** Frees the screens of servers that ended before theirs was marked: an older daemon's, one killed as it started. */
export const freeScreensLeft = async (): Promise<void> => {
    const candidates = (await segmentsNow()).filter(isScreenCandidate);
    if (candidates.length === 0) {
        return;
    }
    const creators = [...new Set(candidates.map(({ creator }) => creator))];
    const alive = await Promise.all(creators.map(running));
    await remove(screensLeft(candidates, new Set(creators.filter((_, index) => alive[index]))));
};
