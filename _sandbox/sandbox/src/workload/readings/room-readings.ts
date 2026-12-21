import { readFile } from "node:fs/promises";
import { type HostRoom, type MemoryReading, READING_FILES, readingFrom } from "@intentic/constants/memory-room";
import type { Taken } from "../room-wait-queue.js";

// The readings the resource budget (resource-budget.ts) judges on: the sandbox's own off its cgroup files, the machine
// under it beside them, and the run of them the budget keeps, shared by everyone asking at once.

// Readings asked for closer together than this share one, so a burst of admissions costs one read.
export const REUSE_MS = 1_000;
// How far back a death certificate may look for a short spell: how long a reading is kept.
export const RECENT_MS = 5 * 60_000;

/* WORK HELD FOR THE HOST IS JUDGED ON WHAT THE HOST SAYS NOW (2026-12-21). The host part of a reading is its agent's last
   heartbeat, up to half a minute old, and every look at held work read that same answer again until the next one came:
   a command held on it waited for a heartbeat, not for memory (hosts/host-memory.ts has the measurements). So a verdict
   that holds work for the host (`RoomJudgement.host`) is taken again on a reading whose host part is no older than this
   before the work is held at all, and while any work is held for the host each look reads one that fresh: the pace
   held work looks at (resource-budget.ts WAIT_INTERVAL_MS). The machine is asked at most once in this long, and only
   then: work the heartbeat's figure admits is admitted on it as before. */
export const HOST_HELD_MAX_AGE_MS = 5_000;

// The reading, by the formula, off files read without blocking; `readText` answers one path with its text or undefined.
export const readMemoryReading = async (
    readText: (path: string) => Promise<string | undefined> = (path) =>
        readFile(path, "utf8")
            // allow(silent-catch): a file this kernel or platform does not have is the absent reading the formula handles
            .catch(() => undefined),
): Promise<MemoryReading> => {
    const texts = new Map(await Promise.all(READING_FILES.map(async (path) => [path, await readText(path)] as const)));
    return readingFrom((path) => texts.get(path));
};

// (2026-11-02) The sandbox's reading with the machine it runs on beside it, so work nobody waits on also waits for that
// machine (memory-room.mjs `hostShortOf`). Where the host part comes from is handed over at boot, once the device hub
// exists (`answerToHost`, from hosts/host-memory.ts); until then, and whenever it answers undefined or fails, the reading
// is the sandbox's own: no host constraint, never no room. `fresh` asks the machine now rather than reading its last
// heartbeat (up to HOST_HEARTBEAT_MS old): what a person's "Free memory" measures before and after by
// (hosts/reclaim/host-reclaim.ts). `maxAgeMs` asks it now only where its last answer is older than that.
export type HostSource = (options?: { readonly fresh?: boolean; readonly maxAgeMs?: number }) => Promise<HostRoom | undefined>;

// How a reading is asked for: `hostMaxAgeMs` is how old the host's answer in it may be (HostSource `maxAgeMs`); left
// out, the host's last answer whatever its age.
interface ReadOptions {
    readonly hostMaxAgeMs?: number | undefined;
}
export type ReadReading = (options?: ReadOptions) => Promise<MemoryReading>;

interface HostAwareReading {
    readonly read: ReadReading;
    readonly answerToHost: (host: HostSource) => void;
}
export const hostAwareReading = (readSandbox: () => Promise<MemoryReading> = () => readMemoryReading()): HostAwareReading => {
    let host: HostSource | undefined;
    return {
        read: async (options) => {
            const [reading, room] = await Promise.all([
                readSandbox(),
                // allow(silent-catch): a host part that cannot be read is no host constraint, never no room
                host?.(options?.hostMaxAgeMs === undefined ? undefined : { maxAgeMs: options.hostMaxAgeMs }).catch(() => undefined),
            ]);
            return room === undefined ? reading : { ...reading, host: room };
        },
        answerToHost: (source) => {
            host = source;
        },
    };
};

export interface Readings {
    // The readings kept, newest last, RECENT_MS back from the newest.
    readonly recent: readonly Taken[];
    // The newest reading where it is younger than `maxAgeMs` (REUSE_MS by default; 0 for one taken now), else one read
    // now, shared with everyone asking meanwhile. `forHost` is for work the host holds: a reading whose host part is no
    // older than HOST_HELD_MAX_AGE_MS, so the newest only where it was taken so.
    readonly take: (maxAgeMs?: number, forHost?: boolean) => Promise<Taken>;
}

// One read at a time: callers arriving while it is out share it.
const sharedRead = (read: () => Promise<MemoryReading>): (() => Promise<MemoryReading>) => {
    let inFlight: Promise<MemoryReading> | undefined;
    return () => {
        if (inFlight === undefined) {
            const pending = read();
            inFlight = pending;
            // Cleared beside the awaiting chain rather than in it, so a caller is not held a tick longer for it.
            const clear = (): void => {
                if (inFlight === pending) {
                    inFlight = undefined;
                }
            };
            void pending.then(clear, clear);
        }
        return inFlight;
    };
};

export const createReadings = (read: ReadReading, now: () => number): Readings => {
    const recent: Taken[] = [];
    const plain = sharedRead(() => read());
    const forHost = sharedRead(() => read({ hostMaxAgeMs: HOST_HELD_MAX_AGE_MS }));
    let takenForHost: Taken | undefined;
    const keep = (taken: Taken): Taken => {
        recent.push(taken);
        while (recent.length > 0 && (recent[0]?.at ?? 0) < taken.at - RECENT_MS) {
            recent.shift();
        }
        return taken;
    };
    return {
        recent,
        take: async (maxAgeMs = REUSE_MS, askHost = false) => {
            const last = recent.at(-1);
            if (last !== undefined && now() - last.at < maxAgeMs && (!askHost || last === takenForHost)) {
                return last;
            }
            if (!askHost) {
                return keep({ at: now(), reading: await plain() });
            }
            takenForHost = keep({ at: now(), reading: await forHost() });
            return takenForHost;
        },
    };
};
