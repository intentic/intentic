import { recentJobProcess, runnerDirOf } from "../../system/resources/process-scan.js";
import { readStats } from "../../system/resources/proc/proc-table.js";
import { type ParsedProcStat, parseProcStat } from "@intentic/base/proc-stat";
import { ownerOf } from "../../seams/workload-stamp.js";
import { readPids } from "../../seams/session-processes.js";
import { readdir, readFile, readlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { writeFileAtomic, writeFileAtomicSync } from "@intentic/base/fs";
import { HOST_CRASH_LOOKBACK_MS } from "@intentic/sandbox-contract/schemas/hosts";
import { z } from "zod";
import { readJsonMarkerSync } from "../../store/plain-files/json-marker.js";
import { GPU_USE_FILE } from "../../system/boot/restarts/restart-record.js";

/* WHO HAD THE GPU WHEN IT RESET (2026-12-21). Every sandbox on a computer used to pause GPU work on any GPU reset that
   computer reported (host-crashes.ts), so one reset on rog paused every sandbox there, and the owner resumed each one in
   its own Overview. The reset that day (LiveKernelEvent 141 at 08:32 local) came while the laptop slept in Modern
   Standby with nothing of a sandbox's on the GPU: the processes holding a GPU context in the watchdog dump were Windows'
   own, Armoury Crate's and an idle Ollama's. A pause keeps a sandbox's own GPU work from hanging the computer again, so
   it now falls only on a sandbox that was using the GPU when it reset, and this module keeps that record.

   Every GPU_SAMPLE_MS it looks for what uses a GPU from here: a process holding a GPU device node open (/dev/dxg, WSL's
   shared GPU; /dev/nvidia*, a Linux host's), which is what using the GPU is whoever started it, and a run in flight
   that `gpu-run --on <device>` sent to one of the owner's computers (bin/gpu-run marks it INTENTIC_GPU_RUN_ON), whose GPU
   is that computer's. A stretch of samples that found some is one span, kept a day in GPU_USE_FILE: written on every
   sample that finds use, so a computer that powers off mid-span leaves the span's last moment on disk, still open. The
   next run reads an open span as the sandbox having gone down while something held the GPU, which is how a bugcheck
   Windows logs only at the next boot is still laid at this sandbox's door. */

export { GPU_USE_FILE };
// Often enough that a reset dated to the minute (a WER dump's name) falls inside a span; a scan here is ~20 ms.
export const GPU_SAMPLE_MS = 15_000;
// How far an event may sit from a span and still be its: a WER dump is dated to the minute, the driver waits seconds
// (TdrDelay) before it resets, and WSL's clock can lag Windows' a little after a sleep.
export const GPU_REACH_MS = 2 * 60_000;
// How long after the sandbox came back a crash it went down in may be logged: Windows writes a bugcheck's record at boot,
// and WER's at sign-in, as the sandbox is starting.
export const GPU_BOOT_REACH_MS = 10 * 60_000;
// A day of spans answers a day of the host's reports (HOST_CRASH_LOOKBACK_MS), with an hour to spare.
const KEEP_MS = HOST_CRASH_LOOKBACK_MS + 60 * 60_000;
const SPANS_KEPT = 200;
// The names one span keeps of what held the GPU: enough to say what to look at.
const NAMES_KEPT = 6;

// The device nodes a process uses a GPU through: WSL's shared GPU, and NVIDIA's on Linux (nvidiactl, nvidia0, nvidia-uvm).
const GPU_NODE = /^\/dev\/(?:dxg|nvidia)/u;
// The variable bin/gpu-run's `--on` sets before it hands the run to `devices exec`, naming the device.
export const GPU_RUN_ON_ENV = "INTENTIC_GPU_RUN_ON";

const GpuHolderSchema = z.object({
    jobId: z.string().optional(),
    runId: z.string().optional(),
    pid: z.number(),
    startTimeTicks: z.number().optional(),
    owner: z.string().optional(),
    name: z.string(),
});
const GpuUseSpanSchema = z.object({
    // The first and the last sample that found the GPU in use, ISO 8601.
    from: z.string(),
    to: z.string(),
    // The processes here that held a GPU device node, by name.
    held: z.array(z.string()).max(NAMES_KEPT),
    // Individual holders at the last sample, separate from the compact crash summary.
    holders: z.array(GpuHolderSchema).optional(),
    // The devices `gpu-run --on` runs from here were on.
    on: z.array(z.string()).max(NAMES_KEPT),
    // Still going: its run has not seen it end. Read at the next boot, it is a run that went down while the GPU was in use.
    open: z.literal(true).optional(),
    // For a span its run went down in: when the next run started, so until when a crash logged at boot may be its.
    downUntil: z.string().optional(),
});
export type GpuUseSpan = z.infer<typeof GpuUseSpanSchema>;
const GpuUseFileSchema = z.object({ spans: z.array(GpuUseSpanSchema).max(SPANS_KEPT) });

/** What one sample found using a GPU from here: process names, and the devices `gpu-run --on` runs are on. */
export interface GpuSample {
    readonly holders?: z.infer<typeof GpuHolderSchema>[];
    readonly held: readonly string[];
    readonly on: readonly string[];
}

/** What this sandbox had on the GPU when a computer's GPU reset: names to show, and whether the sandbox was down by then. */
export interface GpuHold {
    readonly names: readonly string[];
    readonly span: GpuUseSpan;
    readonly down: boolean;
}

const union = (kept: readonly string[], more: readonly string[]): string[] => [...new Set([...kept, ...more])].slice(0, NAMES_KEPT);

// A device as `devices exec` names it, to the machine card: `rog`, from `rog` or `rog:wsl`.
const cardOf = (device: string): string => device.split(":")[0] ?? device;

/** What of a span was on the computer `card`: everything held here (this sandbox's GPU is its host's), and its runs sent there. Pure. */
const namesOn = (span: GpuUseSpan, card: string, self: string): string[] => [
    ...(card === self ? span.held : []),
    ...span.on.filter((device) => cardOf(device) === card).map((device) => `gpu-run --on ${device}`),
];

/**
 * The span of GPU use from this sandbox that a GPU reset on computer `card` at `at` (epoch ms) falls in, newest first:
 * one going at that moment, or one this sandbox went down in before it while it was down. `self` is the card of the
 * computer this sandbox runs on. Pure.
 */
export const heldAround = (spans: readonly GpuUseSpan[], card: string, self: string, at: number): GpuHold | undefined => {
    for (const span of spans.toReversed()) {
        const names = namesOn(span, card, self);
        if (names.length === 0) {
            continue;
        }
        const from = Date.parse(span.from);
        const to = Date.parse(span.to);
        if (from - GPU_REACH_MS <= at && at <= to + GPU_SAMPLE_MS + GPU_REACH_MS) {
            return { names, span, down: false };
        }
        const downUntil = span.downUntil === undefined ? Number.NaN : Date.parse(span.downUntil);
        if (to - GPU_REACH_MS <= at && at <= downUntil + GPU_BOOT_REACH_MS) {
            return { names, span, down: true };
        }
    }
    return undefined;
};

// One process's argv, split.
const argvOf = (text: string): string[] => text.split("\0").filter((arg) => arg !== "");

// `node …/devices exec <device> …`, as gpu-run --on runs it.
const isDevicesExec = (argv: readonly string[]): boolean => argv.some((arg, index) => /(?:^|\/)devices$/u.test(arg) && argv[index + 1] === "exec");

// A file of /proc read whole, or undefined once the process is gone.
const readProc = async (path: string): Promise<string | undefined> => {
    try {
        return await readFile(path, "utf8");
    } catch {
        // a process that ended between the listing and the read uses nothing
        return undefined;
    }
};

const PROC_CONCURRENCY = 8;
const FD_BATCH = 8;

// Immutable cmdline-derived fields cached per live process on `/proc` so 15 s ticks skip re-reading every PID's cmdline.
interface CachedProcCmd {
    readonly key: string;
    readonly runner: string | undefined;
    readonly gpuRunOn: string | undefined;
}
const procCmdCache = new Map<number, CachedProcCmd>();

// Whether one process holds a GPU device node open.
const holdsGpu = async (fdDir: string): Promise<boolean> => {
    let fds: string[];
    try {
        fds = await readdir(fdDir);
    } catch {
        // a process gone, or one this daemon may not look into, holds nothing it can see
        return false;
    }
    for (let at = 0; at < fds.length; at += FD_BATCH) {
        const batch = fds.slice(at, at + FD_BATCH);
        const targets = await Promise.all(
            batch.map((fd) =>
                readlink(join(fdDir, fd)).catch(() => undefined),
            ),
        );
        for (const target of targets) {
            if (target !== undefined && GPU_NODE.test(target)) {
                return true;
            }
        }
    }
    return false;
};

const gpuRunOnFrom = (environ: string): string | undefined => {
    const device = argvOf(environ)
        .find((entry) => entry.startsWith(`${GPU_RUN_ON_ENV}=`))
        ?.slice(GPU_RUN_ON_ENV.length + 1);
    return device !== undefined && device !== "" ? device : undefined;
};

/**
 * What uses a GPU from this container now, read from `/proc`: the processes holding a GPU device node open (only where
 * `devices` says this sandbox has a GPU; a privileged container sees /dev/dxg without being able to drive it), and the
 * `gpu-run --on` runs in flight.
 */
export const sampleGpuUse = async ({ proc = "/proc", devices }: { readonly proc?: string; readonly devices: boolean }): Promise<GpuSample> => {
    const holders: z.infer<typeof GpuHolderSchema>[] = [];
    // The scan already reads every cmdline for remote GPU use. Keep just the runner name for local attribution.
    const runs = new Map<number, string>();
    const sessions = new Map<number, number>();
    const on = new Set<string>();
    const realProc = proc === "/proc";
    const pids = await readPids(proc);
    const stats: ReadonlyMap<number, ParsedProcStat> | undefined = realProc ? await readStats(pids) : undefined;

    await mapPool(pids, PROC_CONCURRENCY, async (pid) => {
        const dir = join(proc, String(pid));
        const liveStat = stats?.get(pid);
        if (realProc && liveStat === undefined) {
            return;
        }
        const cacheKey = realProc && liveStat?.startTimeTicks !== undefined ? `${liveStat.startTimeTicks}:${liveStat.comm}` : undefined;
        const cached = cacheKey === undefined ? undefined : procCmdCache.get(pid);
        const hit = cached !== undefined && cached.key === cacheKey;

        let environ: string | undefined;
        const getEnviron = async (): Promise<string> => (environ ??= (await readProc(join(dir, "environ"))) ?? "");

        const [gpuHeld, cmdline] = await Promise.all([
            devices ? holdsGpu(join(dir, "fd")) : Promise.resolve(false),
            hit ? Promise.resolve(undefined) : readProc(join(dir, "cmdline")),
        ]);

        if (hit) {
            if (devices && cached.runner !== undefined) {
                runs.set(pid, cached.runner);
            }
            if (cached.gpuRunOn !== undefined) {
                on.add(cached.gpuRunOn);
            }
        } else {
            const rawCmdline = cmdline ?? "";
            const runnerPath = runnerDirOf(rawCmdline);
            const runner = runnerPath === undefined ? undefined : basename(runnerPath);
            if (devices && runner !== undefined) {
                runs.set(pid, runner);
            }
            let gpuRunOn: string | undefined;
            if (isDevicesExec(argvOf(rawCmdline))) {
                gpuRunOn = gpuRunOnFrom(await getEnviron());
                if (gpuRunOn !== undefined) {
                    on.add(gpuRunOn);
                }
            }
            if (cacheKey !== undefined) {
                procCmdCache.set(pid, { key: cacheKey, runner, gpuRunOn });
            }
        }

        if (gpuHeld) {
            let name: string;
            let stat: ParsedProcStat | undefined = liveStat;
            let envText: string;
            if (stat !== undefined) {
                name = stat.comm.trim();
                envText = await getEnviron();
            } else {
                const [commText, statText, env] = await Promise.all([
                    readProc(join(dir, "comm")),
                    readProc(join(dir, "stat")),
                    getEnviron(),
                ]);
                name = (commText ?? "").trim();
                stat = parseProcStat(statText ?? "");
                envText = env;
            }
            const owner = ownerOf(envText);
            const startTimeTicks = stat?.startTimeTicks;
            const job = realProc && startTimeTicks !== undefined ? recentJobProcess(pid, startTimeTicks) : undefined;
            if (stat?.session !== undefined) {
                sessions.set(pid, stat.session);
            }
            holders.push({ pid, name: name || String(pid), startTimeTicks, owner, jobId: job?.jobId, runId: job && basename(job.dir) });
        }
    });

    if (stats !== undefined) {
        for (const pid of procCmdCache.keys()) {
            if (!stats.has(pid)) {
                procCmdCache.delete(pid);
            }
        }
    }

    for (const holder of holders) {
        const session = sessions.get(holder.pid);
        if (session !== undefined) {
            holder.runId ??= runs.get(session);
        }
    }
    return { holders, held: holders.map((one) => one.name), on: [...on] };
};

export interface GpuUseRecorder {
    // Samples once and keeps what it found; never called again before the last call settled.
    readonly tick: () => Promise<void>;
    // The spans kept, oldest first.
    readonly spans: () => readonly GpuUseSpan[];
    // Closes a span going, at a clean stop: only a run that went down unawares leaves one open.
    readonly stop: () => void;
}

export interface GpuUseDeps {
    readonly file: string;
    readonly sample: () => Promise<GpuSample>;
    readonly warn: (message: string) => void;
    readonly now?: () => number;
}

/** The record of GPU use from here, read from `deps.file` now, where a span the previous run left open is marked down until now. */
export const createGpuUseRecorder = (deps: GpuUseDeps): GpuUseRecorder => {
    const now = deps.now ?? Date.now;
    const startedAt = new Date(now()).toISOString();
    const spans: GpuUseSpan[] = (readJsonMarkerSync(deps.file, GpuUseFileSchema)?.spans ?? []).map((span) => {
        if (span.open !== true) {
            return span;
        }
        const { open: _ended, ...rest } = span;
        return { ...rest, downUntil: startedAt };
    });
    const kept = (): readonly GpuUseSpan[] => {
        const cutoff = now() - KEEP_MS;
        spans.splice(0, spans.length, ...spans.filter((span) => Date.parse(span.downUntil ?? span.to) >= cutoff).slice(-SPANS_KEPT));
        return spans;
    };
    const unwritten = (error: unknown): void =>
        deps.warn(`gpu: the record of GPU use could not be written, so a GPU reset now may not pause GPU work: ${errorMessage(error)}`);
    // The write under way, which a stop lets finish first: landing after the stop's own, it would leave its span open.
    let saving: Promise<void> | undefined;
    const save = async (): Promise<void> => {
        saving = writeFileAtomic(deps.file, `${JSON.stringify({ spans: kept() })}\n`).catch(unwritten);
        await saving;
        saving = undefined;
    };
    const saveLast = (): void => {
        try {
            // allow(daemon-sync-io): the stop's one write, where nothing may be left to await
            writeFileAtomicSync(deps.file, `${JSON.stringify({ spans: kept() })}\n`);
        } catch (error) {
            unwritten(error);
        }
    };
    const going = (): GpuUseSpan | undefined => {
        const last = spans.at(-1);
        return last?.open === true ? last : undefined;
    };
    const close = (): boolean => {
        const span = going();
        if (span === undefined) {
            return false;
        }
        delete span.open;
        return true;
    };
    let stopped = false;
    return {
        // Its caller never runs two at once (startPeriodic).
        tick: async () => {
            const found = await deps.sample();
            // A clean stop while it sampled: a span opened now would read as a run that went down using the GPU.
            if (stopped) {
                return;
            }
            const at = new Date(now()).toISOString();
            if (found.held.length === 0 && found.on.length === 0) {
                if (close()) {
                    await save();
                }
                return;
            }
            const span = going();
            if (span === undefined) {
                spans.push({
                    from: at,
                    to: at,
                    holders: found.holders?.slice(0, 64),
                    held: union([], found.held),
                    on: union([], found.on),
                    open: true,
                });
            } else {
                span.to = at;
                span.holders = found.holders?.slice(0, 64);
                span.held = union(span.held, found.held);
                span.on = union(span.on, found.on);
            }
            await save();
        },
        spans: () => spans,
        stop: () => {
            stopped = true;
            if (!close()) {
                return;
            }
            if (saving === undefined) {
                saveLast();
            } else {
                void saving.then(saveLast);
            }
        },
    };
};
