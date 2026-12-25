import { closeSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import type { ReadText } from "../cgroup.js";
import { type ParsedProcStat, type ParsedProcStatus, parseProcStat, parseProcStatus } from "../proc-stat.js";

// Every process's stat and status lines, for the samplers that look at the whole machine every few seconds while work runs.
//
// Read synchronously, a slice at a time, with the event loop let through in between. The kernel answers these from
// memory, so a read never waits on a disk, and what an asynchronous one costs is its trips to the thread pool, which
// grow with the machine's load: for 548 processes under a load of 75 (2026-12-22), 162 ms of CPU one at a time and 71 ms
// sixteen at once, against 7 ms this way, about 1 ms a slice.
const SLICE = 64;
// A stat line is ~1.1 kB and a /proc/<pid>/status file is ~1.5-2.5 kB; 8 kB reads either whole in one syscall.
const LINE_BYTES = 8_192;

const line = Buffer.allocUnsafe(LINE_BYTES);

const procFile = (path: string): string => {
    let fd: number | undefined;
    try {
        // allow(daemon-sync-io): /proc/<pid>/stat and status come from kernel memory, not disk, and a slice is ~1 ms
        fd = openSync(path, "r");
        // allow(daemon-sync-io): as above; the whole file is one read
        return line.toString("utf8", 0, readSync(fd, line, 0, LINE_BYTES, 0));
    } catch {
        // allow(silent-catch): the process exited between the listing and this read, the ordinary case; it is not in the table
        return "";
    } finally {
        if (fd !== undefined) {
            // allow(daemon-sync-io): as above; nothing is written, so nothing waits to be flushed
            closeSync(fd);
        }
    }
};

/** The stat of each of `pids` still running, by pid. */
export type ReadStats = (pids: readonly number[]) => Promise<Map<number, ParsedProcStat>>;

export const readStatsIn =
    (procRoot: string): ReadStats =>
    async (pids) => {
        const stats = new Map<number, ParsedProcStat>();
        for (let at = 0; at < pids.length; at += SLICE) {
            if (at > 0) {
                await new Promise(setImmediate);
            }
            for (const pid of pids.slice(at, at + SLICE)) {
                const text = procFile(join(procRoot, String(pid), "stat"));
                const stat = text === "" ? undefined : parseProcStat(text);
                if (stat !== undefined) {
                    stats.set(pid, stat);
                }
            }
        }
        return stats;
    };

export const readStats: ReadStats = readStatsIn("/proc");

/** The status (VmRSS, VmSwap, Threads, VmHWM) of each of `pids` still running, by pid. */
export type ReadStatuses = (pids: readonly number[]) => Promise<Map<number, ParsedProcStatus>>;

export const readStatusesIn =
    (procRoot: string): ReadStatuses =>
    async (pids) => {
        const statuses = new Map<number, ParsedProcStatus>();
        for (let at = 0; at < pids.length; at += SLICE) {
            if (at > 0) {
                await new Promise(setImmediate);
            }
            for (const pid of pids.slice(at, at + SLICE)) {
                const text = procFile(join(procRoot, String(pid), "status"));
                if (text !== "") {
                    statuses.set(pid, parseProcStatus(text));
                }
            }
        }
        return statuses;
    };

export const readStatuses: ReadStatuses = readStatusesIn("/proc");

// Reads in flight at once from a source that only answers text.
const READ_CONCURRENCY = 8;

/** The same from a source of texts: a fake, or a /proc that is not this machine's to open. */
export const statsThrough =
    (read: ReadText): ReadStats =>
    async (pids) => {
        const stats = new Map<number, ParsedProcStat>();
        await mapPool(pids, READ_CONCURRENCY, async (pid) => {
            const text = await read(`/proc/${pid}/stat`);
            const stat = text === undefined ? undefined : parseProcStat(text);
            if (stat !== undefined) {
                stats.set(pid, stat);
            }
        });
        return stats;
    };
