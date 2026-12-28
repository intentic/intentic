import { statfs } from "node:fs/promises";

// What stays free on a disk whatever arrives on it: this much, or a tenth of it. A sandbox whose disk is full answers
// nothing, so a file that would leave less is refused before it is written.
const KEEP_FREE_BYTES = 5 * 1024 ** 3;
const KEEP_FREE_SHARE = 0.1;

/** Whether `bytes` more in `dir` leave its disk with room enough. */
export const leavesRoom = async (dir: string, bytes: number): Promise<boolean> => {
    const { bavail, blocks, bsize } = await statfs(dir);
    return bavail * bsize - bytes >= Math.min(blocks * bsize * 0.5, Math.max(KEEP_FREE_BYTES, blocks * bsize * KEEP_FREE_SHARE));
};
