import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { errnoCode, errorMessage } from "@intentic/base/errors";
import { z } from "zod";
import {
    MEMORY_KILLS_FILE,
    type MemoryKill,
    MemoryKillSchema,
    NETD_KILLS_FILE,
    type NetdKill,
    NetdKillSchema,
    parseLines,
    PRESSURE_FILE,
    type PressureSample,
    PressureSampleSchema,
} from "../../resources/memory-records.js";
import { RESOURCE_METRICS_FILE } from "../../resources/resource-metrics.js";

/* THE MEMORY TRAIL A STOP LEAVES, READ BACK AT THE NEXT BOOT (2026-11-05). netd writes what it killed and what it did to
   the daemon, and its samples while memory is short; the daemon writes what the kernel killed inside the sandbox's own
   bound (memory-records.ts names the three files). They are read at boot, synchronously, before anything else runs
   (boot-marker.ts files the post-mortem on the restart record as it claims the exit marker), so each read is bounded:
   only the newest TAIL_BYTES of a file, and the rotated `<file>.1` before it, are read. A line a kill tore mid-write is
   skipped by parseLines; a file that is not there is an empty trail; one that cannot be read is an empty trail with the
   reason, for the post-mortem to say. A running daemon asks the same of the same files (what was killed around a
   runtime's death, agent/run/turn/holds/memory-kill.ts recentMemoryKills) through readTrailLive, which reads the same
   lines the same way and waits for the disk off the event loop. */

// A day of pressure samples at one every few seconds is a few MiB; a post-mortem reaches back one restart chain, so the
// newest few MiB of each file are what it can use.
const TAIL_BYTES = 4 * 1024 * 1024;

export interface Trail<T> {
    readonly rows: readonly T[];
    // Why a file that is there could not be read.
    readonly unreadable?: string;
}

// The whole lines of what was read of a file `size` bytes long: started mid-file, the first line is a fragment.
const wholeLines = (buffer: Buffer, read: number, size: number): string => {
    const text = buffer.toString("utf8", 0, read);
    return size > buffer.length ? text.slice(text.indexOf("\n") + 1) : text;
};

// The newest `maxBytes` of a file, from the first whole line in them; undefined for a file that is not there.
const tailOf = (path: string, maxBytes: number): string | undefined => {
    let fd: number;
    try {
        // allow(daemon-sync-io): boot-only, for the post-mortem the boot marker files before the daemon serves anything
        fd = openSync(path, "r");
    } catch (error) {
        if (errnoCode(error) === "ENOENT") {
            return undefined;
        }
        throw error;
    }
    try {
        // allow(daemon-sync-io): as above
        const size = fstatSync(fd).size;
        const length = Math.min(size, maxBytes);
        const buffer = Buffer.alloc(length);
        let read = 0;
        while (read < length) {
            // allow(daemon-sync-io): as above
            const got = readSync(fd, buffer, read, length - read, size - length + read);
            if (got === 0) {
                break;
            }
            read += got;
        }
        return wholeLines(buffer, read, size);
    } finally {
        // allow(daemon-sync-io): as above
        closeSync(fd);
    }
};

const tailOfLive = async (path: string, maxBytes: number): Promise<string | undefined> => {
    let handle: Awaited<ReturnType<typeof open>>;
    try {
        handle = await open(path, "r");
    } catch (error) {
        if (errnoCode(error) === "ENOENT") {
            return undefined;
        }
        throw error;
    }
    try {
        const { size } = await handle.stat();
        const length = Math.min(size, maxBytes);
        const buffer = Buffer.alloc(length);
        let read = 0;
        while (read < length) {
            const { bytesRead } = await handle.read(buffer, read, length - read, size - length + read);
            if (bytesRead === 0) {
                break;
            }
            read += bytesRead;
        }
        return wholeLines(buffer, read, size);
    } finally {
        await handle.close();
    }
};

const trailNames = (file: string): readonly string[] => [`${file}.1`, file];

const problemOf = (name: string, error: unknown): string => `${name}: ${errnoCode(error) ?? errorMessage(error)}`;

const trailOf = <T>(rows: readonly T[], problems: readonly string[]): Trail<T> =>
    problems.length === 0 ? { rows } : { rows, unreadable: problems.join("; ") };

/**
 * The rows of `<file>.1` then `<file>` under `logsDir` that parse as `schema`, oldest first, from the newest `tailBytes`
 * of each. Never throws. For the boot's post-mortem, which waits for nothing; a running daemon asks readTrailLive.
 */
const readTrail = <T>(logsDir: string, file: string, schema: z.ZodType<T>, tailBytes: number = TAIL_BYTES): Trail<T> => {
    const rows: T[] = [];
    const problems: string[] = [];
    for (const name of trailNames(file)) {
        try {
            rows.push(...parseLines(tailOf(join(logsDir, name), tailBytes) ?? "", schema));
        } catch (error) {
            problems.push(problemOf(name, error));
        }
    }
    return trailOf(rows, problems);
};

/** readTrail for a daemon that serves. */
export const readTrailLive = async <T>(logsDir: string, file: string, schema: z.ZodType<T>, tailBytes: number = TAIL_BYTES): Promise<Trail<T>> => {
    const rows: T[] = [];
    const problems: string[] = [];
    for (const name of trailNames(file)) {
        try {
            rows.push(...parseLines((await tailOfLive(join(logsDir, name), tailBytes)) ?? "", schema));
        } catch (error) {
            problems.push(problemOf(name, error));
        }
    }
    return trailOf(rows, problems);
};

/** The three records, as far as the files reach. */
interface MemoryTrail {
    readonly kills: Trail<MemoryKill>;
    readonly netd: Trail<NetdKill>;
    readonly pressure: Trail<PressureSample>;
}

export const readMemoryTrail = (logsDir: string): MemoryTrail => ({
    kills: readTrail(logsDir, MEMORY_KILLS_FILE, MemoryKillSchema),
    netd: readTrail(logsDir, NETD_KILLS_FILE, NetdKillSchema),
    pressure: readTrail(logsDir, PRESSURE_FILE, PressureSampleSchema),
});

/* THE DAEMON'S LAST SIGN OF LIFE. */

// The daemon writes one sample of its resources a minute while it runs (system/resources/resource-metrics.ts), so the
// newest says it was alive then: for a run killed with nothing on file naming the moment, that is the nearest thing to
// its end (post-mortem.ts stopOf). A sample is some 10 KB of process rows, so the last few are in this much of the end.
const SAMPLES_TAIL_BYTES = 64 * 1024;
const SampleAtSchema = z.object({ at: z.string() });

/** When the daemon wrote its newest minute samples under `logsDir`, epoch ms, oldest first; none on file reads as none. */
export const readDaemonSamples = (logsDir: string): number[] =>
    readTrail(logsDir, RESOURCE_METRICS_FILE, SampleAtSchema, SAMPLES_TAIL_BYTES).rows.flatMap(({ at }) => {
        const ms = Date.parse(at);
        return Number.isNaN(ms) ? [] : [ms];
    });

/* BOOTS THAT NEVER FINISHED STARTING. */

// netd's HELLO_DEADLINE (_sandbox/netd/crates/netd/src/vitals.blood): how long a started daemon has to say hello before netd
// kills it. A `no-hello` kill without its own `silentMs` is taken to have waited this long.
export const NO_HELLO_DEADLINE_MS = 3 * 60_000;
// A boot is recorded a moment after netd spawned it (the process loads, then prepareDaemonProcess records it): this much
// earlier than the spawn netd dates still reads as the same daemon, for clocks rounded to the millisecond or stepped.
const SPAWN_SLACK_MS = 5_000;

/**
 * The boots (epoch ms, as boot-history.json keeps them) that never finished starting: netd killed the daemon it had
 * started for not saying hello (`no-hello` in netd-kills.jsonl). Such a kill belongs to the newest boot before it, if
 * that boot came after netd spawned the daemon it killed (the kill's time less how long it waited); an older one is a
 * boot before it, and the daemon netd killed never got as far as recording its own.
 */
export const neverStartedBoots = (boots: readonly number[], kills: readonly NetdKill[]): ReadonlySet<number> => {
    const sorted = boots.toSorted((a, b) => a - b);
    const never = new Set<number>();
    for (const kill of kills) {
        if (kill.kind !== "no-hello") {
            continue;
        }
        const boot = sorted.findLast((at) => at <= kill.at);
        const spawnedAt = kill.at - (kill.silentMs ?? NO_HELLO_DEADLINE_MS);
        if (boot !== undefined && boot >= spawnedAt - SPAWN_SLACK_MS) {
            never.add(boot);
        }
    }
    return never;
};
