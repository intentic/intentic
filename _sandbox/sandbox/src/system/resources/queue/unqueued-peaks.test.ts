import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { ScannedProcess } from "../process-scan.js";
import { unqueuedBytes, watchUnqueuedPeaks } from "./unqueued-peaks.js";

/* WHAT AN AGENT'S LINE TOOK OUTSIDE THE QUEUE (2026-11-25, the shinobi-society audit): per runner, the resident memory
   and swap of its session's processes the queue does not already cover, at its peak, recorded under the line's signature
   once the runner goes, when that peak was a gibibyte or more. Every process is staged as the shared scan reports it. */

const GIB = 1024 ** 3;
const PAGE = 4096;
const GEN = "/tmp/intentic-run-Gen1";
const BUILD = "/tmp/intentic-run-Bld2";
const SIGNATURE = { key: "learned @shinobi-society: python3 tools/gen.py", command: "python3 tools/gen.py" };

const proc = (pid: number, gib: number, extra: Partial<ScannedProcess> = {}): ScannedProcess => ({
    pid,
    comm: "x",
    ppid: 1,
    pgrp: pid,
    owner: undefined,
    role: "other",
    program: undefined,
    rssPages: Math.round((gib * GIB) / PAGE),
    ...extra,
});

const harness = (texts: Record<string, string> = {}) => {
    const recorded: [string, string, number][] = [];
    let scanned: ScannedProcess[] = [];
    const watch = watchUnqueuedPeaks({
        record: async (key, command, peakBytes) => {
            recorded.push([key, command, peakBytes]);
        },
        scan: async () => scanned,
        readText: async (path) => texts[path],
        pageBytes: async () => PAGE,
        sampleMs: 0,
    });
    const look = async (now: ScannedProcess[]): Promise<void> => {
        scanned = now;
        await watch.look();
    };
    return { recorded, look, texts };
};

test("a runner's unqueued processes are summed with their swap, and those the queue covers are left out", async () => {
    const status = new Map([["/proc/11/status", "Name:\tpython3\nVmSwap:\t  524288 kB\n"]]);
    const bytes = await unqueuedBytes(
        [
            proc(10, 0.01, { runDir: GEN }),
            proc(11, 2, { runDir: GEN }),
            // cargo and its rustc, under a slot: priced and measured by the queue already.
            proc(12, 6, { runDir: GEN, queued: true }),
            proc(20, 1.5, { runDir: BUILD, queued: true }),
            proc(30, 9),
        ],
        async (path) => status.get(path),
        PAGE,
    );
    expect([...bytes]).toEqual([
        [GEN, Math.round((0.01 * GIB) / PAGE) * PAGE + 2 * GIB + 0.5 * GIB],
        [BUILD, 0],
    ]);
});

test("a heavy line's peak is recorded once its runner goes, under the signature beside it", async () => {
    const { recorded, look, texts } = harness();
    texts[`${GEN}/signature`] = JSON.stringify(SIGNATURE);
    await look([proc(10, 0.01, { runDir: GEN }), proc(11, 1, { runDir: GEN })]);
    await look([proc(10, 0.01, { runDir: GEN }), proc(11, 3.5, { runDir: GEN })]);
    // Its dir is removed as the command ends; the signature was read while it ran.
    delete texts[`${GEN}/signature`];
    await look([proc(10, 0.01, { runDir: GEN }), proc(11, 0.5, { runDir: GEN })]);
    expect(recorded).toEqual([]);
    await look([]);
    expect(recorded).toEqual([[SIGNATURE.key, SIGNATURE.command, Math.round((0.01 * GIB) / PAGE) * PAGE + 3.5 * GIB]]);
    // Recorded once.
    await look([]);
    expect(recorded).toHaveLength(1);
});

test("a light line, a covered one and one with no signature record nothing", async () => {
    const { recorded, look, texts } = harness();
    texts[`${GEN}/signature`] = JSON.stringify(SIGNATURE);
    texts[`${BUILD}/signature`] = JSON.stringify({ key: "learned @x: cargo build", command: "cargo build" });
    await look([proc(11, 0.9, { runDir: GEN }), proc(20, 8, { runDir: BUILD, queued: true }), proc(30, 4, { runDir: "/tmp/intentic-run-NoSig" })]);
    await look([]);
    expect(recorded).toEqual([]);
});

test("a signature that does not parse names no line", async () => {
    const { recorded, look, texts } = harness();
    texts[`${GEN}/signature`] = "{not json";
    await look([proc(11, 4, { runDir: GEN })]);
    await look([]);
    expect(recorded).toEqual([]);
});

test("a peak that cannot be written, or a scan that fails, is a look that measured nothing", async () => {
    let fail = true;
    const watch = watchUnqueuedPeaks({
        record: () => Promise.reject(new Error("disk full")),
        scan: async () => {
            if (fail) {
                throw new Error("procfs gone");
            }
            return [];
        },
        readText: async () => JSON.stringify(SIGNATURE),
        pageBytes: async () => PAGE,
        sampleMs: 0,
    });
    await expect(watch.look()).resolves.toBeUndefined();
    fail = false;
    await expect(watch.look()).resolves.toBeUndefined();
    watch.stop();
});

// The scan used to walk every process every three seconds on an idle sandbox; now a capture dir appearing starts it, and
// a look that finds no runner once the dir's grace is out stops it.
test("sampling runs only while a runner runs or a capture dir has just appeared", async () => {
    jest.useFakeTimers();
    let clock = 1_000_000;
    let scans = 0;
    let scanned: ScannedProcess[] = [];
    let appeared: (() => void) | undefined;
    const watch = watchUnqueuedPeaks({
        record: async () => undefined,
        scan: async () => {
            scans += 1;
            return scanned;
        },
        readText: async () => undefined,
        pageBytes: async () => PAGE,
        sampleMs: 3_000,
        now: () => clock,
        runsAppear: (heard) => {
            appeared = heard;
            return () => {
                appeared = undefined;
            };
        },
    });
    const tick = async (ms: number): Promise<void> => {
        clock += ms;
        await advanceTimersByTimeAsync(ms);
    };
    try {
        // The boot's look finds nothing, and nothing is sampled after it.
        await tick(0);
        expect([scans, jest.getTimerCount()]).toEqual([1, 0]);
        await tick(60_000);
        expect(scans).toBe(1);
        // A dir appears; its runner starts a moment later and is sampled until it goes.
        appeared?.();
        await tick(3_000);
        scanned = [proc(11, 2, { runDir: GEN })];
        await tick(3_000);
        await tick(30_000);
        const whileRunning = scans;
        expect(jest.getTimerCount()).toBe(1);
        scanned = [];
        await tick(3_000);
        expect([scans, jest.getTimerCount()]).toEqual([whileRunning + 1, 0]);
        await tick(60_000);
        expect(scans).toBe(whileRunning + 1);
    } finally {
        watch.stop();
        jest.useRealTimers();
    }
    expect(appeared).toBeUndefined();
});
