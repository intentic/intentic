import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Logger } from "pino";
import { z } from "zod";
import type { JsonFile } from "../../../store/json-file.js";
import { cacheFile } from "../../../store/open-document.js";

// The daemon's first two minutes, sampled from the start: a boot stall (the editor's whole reconnect burst waits on it)
// is over before anyone could attach a profiler, so this one is already running, and its profile is kept only when the
// loop stalled. `fileq` reads the file as functions ranked by cost.
//
// ONLY A START WITH SOMETHING TO LEARN IS SAMPLED (2026-12-24). Starting the profiler holds the event loop while V8 lists
// every function the daemon has loaded: 140 ms of each start, before anything listened, and each wake of a sleeping
// sandbox is a start somebody waits for. So it samples a build's first start (an update's, whatever it converts) and
// every start after one that stalled, until one passes without a stall. Any other start only measures the loop's
// longest pause: a stall there is logged with its length, and the start after it is sampled.

// Covers the reconnect burst that follows a restart; every boot stall measured began within 5 s and lasted under 25.
const WINDOW_MS = 120_000;
// The watchdog's own threshold (loop-watchdog.ts): a shorter pause is not one anybody felt.
const STALL_MS = 1_500;
// Microseconds between samples; a 10 s stall leaves 5,000 of them.
const SAMPLE_US = 2_000;
// Boot profiles held in the logs directory, newest first; each is a few MB.
const KEEP = 3;
const PREFIX = "boot-";
const SUFFIX = ".cpuprofile";
// What the last start to pass its window left, beside the profiles: which build ran, and whether its loop stalled. A
// start that ended sooner leaves it as it was, so the next is decided the same way.
const LAST_FILE = "boot-profile.json";
const LastStartSchema = z.object({ build: z.string(), stalled: z.boolean() });
type LastStart = z.infer<typeof LastStartSchema>;
const lastStartFile = (dir: string): JsonFile<LastStart | undefined> =>
    cacheFile<LastStart | undefined>(join(dir, LAST_FILE), {
        parse: (raw) => LastStartSchema.safeParse(raw).data,
        fallback: () => undefined,
    });

export interface BootProfile {
    readonly stop: () => void;
    /**
     * Resolves once the profiler is sampling, so what came before it is in no profile (at once on a start that is not
     * sampled); rejects if it could not start.
     */
    readonly ready: Promise<void>;
}

export interface BootProfileOptions {
    /** The build that is starting (version.ts buildId). */
    readonly build: string;
    readonly windowMs?: number;
    readonly stallMs?: number;
}

// Whether this start is sampled: the last one on file ran another build, or stalled. Nothing on file, or nothing that
// reads, is a first start.
const isDue = async (dir: string, build: string): Promise<boolean> => {
    const last = await lastStartFile(dir).read();
    return last === undefined || last.stalled || last.build !== build;
};

const prune = async (dir: string): Promise<void> => {
    const kept = (await readdir(dir)).filter((name) => name.startsWith(PREFIX) && name.endsWith(SUFFIX));
    // ISO stamps sort as text in time order.
    await Promise.all(
        kept
            .toSorted((a, b) => b.localeCompare(a))
            .slice(KEEP)
            .map((name) => rm(join(dir, name), { force: true })),
    );
};

export const startBootProfile = (logger: Logger, dir: string, options: BootProfileOptions): BootProfile => {
    const { build } = options;
    const windowMs = options.windowMs ?? WINDOW_MS;
    const stallMs = options.stallMs ?? STALL_MS;
    const startedAt = new Date();
    // Set once this start is known to be sampled.
    let session: Session | undefined;
    const delay = monitorEventLoopDelay({ resolution: 20 });
    let over = false;
    const started = (async (): Promise<void> => {
        delay.enable();
        if (!(await isDue(dir, build))) {
            return;
        }
        session = new Session();
        session.connect();
        await session.post("Profiler.enable");
        await session.post("Profiler.setSamplingInterval", { interval: SAMPLE_US });
        await session.post("Profiler.start");
    })();
    const sampled = async (): Promise<unknown> => {
        if (session === undefined) {
            return undefined;
        }
        const { profile } = await session.post("Profiler.stop");
        session.disconnect();
        return profile;
    };
    const end = async (keep: boolean): Promise<void> => {
        await started;
        const profile = await sampled();
        delay.disable();
        if (!keep) {
            return;
        }
        const worstStallMs = Math.round(delay.max / 1e6);
        const stalled = worstStallMs >= stallMs;
        await mkdir(dir, { recursive: true });
        await lastStartFile(dir).update(() => ({ build, stalled }));
        if (!stalled) {
            return;
        }
        if (profile === undefined) {
            logger.warn({ worstStallMs }, "boot: the event loop stalled while starting; the next start is profiled");
            return;
        }
        const file = join(dir, `${PREFIX}${startedAt.toISOString().replaceAll(":", "-")}${SUFFIX}`);
        await writeFile(file, JSON.stringify(profile));
        await prune(dir);
        logger.warn({ file, worstStallMs }, "boot: the event loop stalled while starting; the CPU profile of those minutes is kept");
    };
    const settle = (keep: boolean): void => {
        if (over) {
            return;
        }
        over = true;
        void end(keep).catch((error: unknown) => logger.warn({ err: error }, "boot: the start-up profile could not be taken"));
    };
    // The window counts from the first sample, not from the call: a profiler slow to start on a loaded host (2.5 s on a CI
    // runner, 2026-11-05) otherwise spends the window before it samples anything. A start that failed settles at once,
    // so it is logged.
    let timer: NodeJS.Timeout | undefined;
    void started.then(
        () => {
            if (!over) {
                timer = setTimeout(() => settle(true), windowMs);
                // The profile must never be what keeps the daemon alive.
                timer.unref();
            }
        },
        () => settle(true),
    );
    return {
        ready: started,
        stop: () => {
            clearTimeout(timer);
            settle(false);
        },
    };
};
