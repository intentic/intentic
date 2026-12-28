import { parseProcStat } from "@intentic/base/proc-stat";
import type { ReadText } from "./cgroup.js";

// The memory figures of /proc/<pid>/status this daemon reads; swap is only there, never in stat.
export interface ParsedProcStatus {
    readonly rssBytes: number;
    readonly rssHighWaterBytes: number;
    readonly rssAnonymousBytes: number;
    readonly rssFileBytes: number;
    readonly rssSharedBytes: number;
    readonly swapBytes: number;
    readonly threads: number;
}

const statusText = (text: string, key: string): string | undefined => new RegExp(`^${key}:\\s+(.+)$`, "mu").exec(text)?.[1]?.trim();
const statusNumber = (text: string, key: string): number => Number(statusText(text, key)?.split(/\s+/u)[0] ?? 0);
const statusBytes = (text: string, key: string): number => statusNumber(text, key) * 1024;

export const parseProcStatus = (text: string): ParsedProcStatus => ({
    rssBytes: statusBytes(text, "VmRSS"),
    rssHighWaterBytes: statusBytes(text, "VmHWM"),
    rssAnonymousBytes: statusBytes(text, "RssAnon"),
    rssFileBytes: statusBytes(text, "RssFile"),
    rssSharedBytes: statusBytes(text, "RssShmem"),
    swapBytes: statusBytes(text, "VmSwap"),
    threads: statusNumber(text, "Threads"),
});

// What `pid` has swapped out; 0 for one that is gone or unreadable.
export const readSwapBytes = async (read: ReadText, pid: number): Promise<number> => parseProcStatus((await read(`/proc/${pid}/status`)) ?? "").swapBytes;

export const parentPid = (stat: string): number | undefined => {
    const ppid = parseProcStat(stat)?.ppid;
    return ppid !== undefined && ppid > 0 ? ppid : undefined;
};
