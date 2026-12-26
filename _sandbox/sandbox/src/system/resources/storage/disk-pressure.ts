import { startPeriodic } from "@intentic/base/async";
import type { DiskPressure, DiskPressureLevel, StorageScan } from "@intentic/sandbox-contract/schemas/metrics";
import type { Logger } from "pino";
import { present } from "../../../opt.js";
import type { HistorySpace } from "./checkout-space.js";

// THE DISK-PRESSURE WATCH (2026-11-03). On 11-02 shinobi's history volume went from 4% free to nothing in seventeen
// minutes; five conversations' rebases died half-written, and the only word anywhere was Claude Code's own "Disk full"
// banner. Nothing in the sandbox looked at the disk between hourly sweeps. This looks once a minute, and:
// - under REAP_BELOW free, or the threshold this sandbox's share of the disk gives it (disk-share.ts), removes build
//   output from settled checkouts (landed first, then the longest idle) until the volume is back over it: the one thing
//   on a full disk that is large, regenerable and nobody's work;
// - under LOW_BELOW and CRITICAL_BELOW, tells the owner once per level (a push, and the attention row the editor
//   draws while the level stands), and again only after the disk has been back over REAP_BELOW, so a volume that
//   hovers at 9% is said once, not every minute.
// Fractions of the volume rather than bytes: the same 50 GB is a crisis on a 200 GB disk and a margin on 4 TB.
// (2026-12-19) REAP_BELOW was the default of a setting, `diskReapBelowPercent`, which nobody set differently from what the
// sandbox can judge for itself: build output is regenerable, so reaping it early costs a rebuild and reaping it late costs
// the disk. It is the sandbox's own number now.
export const REAP_BELOW = 0.15;
export const LOW_BELOW = 0.1;
const CRITICAL_BELOW = 0.05;

const RANK = { ok: 0, reaping: 1, low: 2, critical: 3 } as const satisfies Record<DiskPressureLevel, number>;

export const pressureLevel = (space: HistorySpace, reapBelow: number = REAP_BELOW): DiskPressureLevel => {
    if (space.totalBytes <= 0) {
        return "ok";
    }
    const free = space.freeBytes / space.totalBytes;
    if (free < CRITICAL_BELOW) {
        return "critical";
    }
    if (free < LOW_BELOW) {
        return "low";
    }
    return free < reapBelow ? "reaping" : "ok";
};

// The categories a warning names as what is using the disk.
const USING_SHOWN = 3;

const usingOf = (scan: StorageScan | undefined): DiskPressure["using"] =>
    (scan?.categories ?? [])
        .toSorted((left, right) => right.bytes - left.bytes)
        .slice(0, USING_SHOWN)
        .map(({ id, bytes }) => ({ id, bytes }));

// LAST RESORTS, AFTER THE CHECKOUTS (2026-11-12). On shinobi the checkouts' build output was a fraction of what filled
// the disk: the main checkout's own Cargo `incremental/` held 68 GB and artifacts 56 GB, and nothing the watch could
// reach freed either. Each relief here is regenerable or the turn's leftovers, taken only while the disk stays short.
export interface PressureRelief {
    readonly name: string;
    // How many things it removed, stopping by itself once `enough`; undefined where it could not look now (a build it must
    // not disturb runs), which says nothing about what there is to take.
    readonly free: (enough: () => Promise<boolean>) => Promise<number | undefined>;
}

// AN EMPTY LOOK IS BELIEVED UNTIL THE DISK CHANGES (2026-12-26). A disk can stay short for days with nothing left to take,
// and every relief then searched its whole tree again each minute: on the intentic sandbox 900,000 files a pass, with every
// reference clone compacted already, which kept the daemon's one thread busy a third of the time with no agent at work
// (3% in the hours the disk had room).
// So a relief that found nothing, or failed, rests. It is asked again at the very next look where the level got worse or
// free space fell by FELL_BY of the most there has been since, and after ASK_AGAIN_MS whatever the disk did, since what may
// go also comes with age. One that removed something, could not look or stopped because there was room never rests.
const FELL_BY = 0.05;
export const ASK_AGAIN_MS = 15 * 60_000;

interface EmptyLook {
    readonly at: number;
    readonly level: DiskPressureLevel;
    // The most free space read since: what a fall is measured from.
    readonly mostFree: number;
}

const resting = (look: EmptyLook | undefined, space: HistorySpace, level: DiskPressureLevel, now: number): boolean =>
    look !== undefined && now - look.at < ASK_AGAIN_MS && RANK[level] <= RANK[look.level] && space.freeBytes > look.mostFree * (1 - FELL_BY);

export interface DiskPressureDeps {
    readonly read: () => Promise<HistorySpace>;
    // The free fraction the watch starts removing under, read each tick: this sandbox's by its share of the disk
    // (disk-share.ts), REAP_BELOW where nothing says. Once started it goes on until at least REAP_BELOW is free.
    readonly reapBelow?: () => Promise<number>;
    // Removes settled checkouts' build output until `enough`; resolves how many checkouts it took some from.
    readonly reap: (enough: () => Promise<boolean>) => Promise<number>;
    // What else may go, in order, while the disk is still short once checkouts' build output is gone.
    readonly reliefs?: readonly PressureRelief[];
    readonly lastScan: () => Promise<StorageScan | undefined>;
    // The owner told, once per level crossed.
    readonly tell: (level: "low" | "critical", state: DiskPressure) => Promise<void>;
    // The level or the last reap moved: the editor's row reads it again.
    readonly changed: () => void;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now: () => number;
}

interface DiskPressureWatch {
    readonly tick: () => Promise<void>;
    readonly state: () => DiskPressure;
}

// Each relief not at rest, in order, until the disk has room; the reading after the last one that removed anything.
const relieve = async (
    deps: DiskPressureDeps,
    from: HistorySpace,
    reapBelow: number,
    enough: () => Promise<boolean>,
    empty: Map<PressureRelief, EmptyLook>,
): Promise<{ space: HistorySpace; level: DiskPressureLevel }> => {
    let space = from;
    let level = pressureLevel(space, reapBelow);
    for (const relief of deps.reliefs ?? []) {
        if (level === "ok") {
            break;
        }
        if (resting(empty.get(relief), space, level, deps.now())) {
            continue;
        }
        const ahead = space.freeBytes;
        let roomy = false;
        const removed = await relief
            .free(async () => (roomy = await enough()))
            .catch((error: Error) => {
                deps.logger.warn({ err: error, relief: relief.name }, "storage: a disk-pressure relief failed");
                return 0;
            });
        if (removed === 0 && !roomy) {
            empty.set(relief, { at: deps.now(), level, mostFree: ahead });
        } else {
            empty.delete(relief);
        }
        if (removed !== undefined && removed > 0) {
            space = await deps.read();
            level = pressureLevel(space, reapBelow);
            deps.logger.info({ relief: relief.name, removed, bytes: Math.max(0, space.freeBytes - ahead), level }, "storage: the disk was still short; removed more");
        }
    }
    return { space, level };
};

const UNMEASURED: DiskPressure = { level: "ok", freeBytes: 0, totalBytes: 0, measuredAt: 0, using: [] };

export const createDiskPressureWatch = (deps: DiskPressureDeps): DiskPressureWatch => {
    let state: DiskPressure = UNMEASURED;
    // The worst level the owner was told of since the disk last had room.
    let told: DiskPressureLevel = "ok";
    const empty = new Map<PressureRelief, EmptyLook>();
    const tick = async (): Promise<void> => {
        const before = await deps.read();
        for (const [relief, look] of empty) {
            empty.set(relief, { ...look, mostFree: Math.max(look.mostFree, before.freeBytes) });
        }
        const startBelow = (await deps.reapBelow?.()) ?? REAP_BELOW;
        // A sandbox that waits for LOW_BELOW does not stop a hair above it, or it would be back, and the owner told
        // again, a minute later.
        const reapBelow = Math.max(startBelow, REAP_BELOW);
        const starting = pressureLevel(before, startBelow);
        let space = before;
        let level = starting;
        let reaped = state.reaped;
        if (level !== "ok") {
            const enough = async (): Promise<boolean> => pressureLevel(await deps.read(), reapBelow) === "ok";
            const checkouts = await deps.reap(enough).catch((error: Error) => {
                deps.logger.warn({ err: error }, "storage: could not remove build output from settled checkouts");
                return 0;
            });
            if (checkouts > 0) {
                space = await deps.read();
                level = pressureLevel(space, reapBelow);
                reaped = { bytes: Math.max(0, space.freeBytes - before.freeBytes), checkouts, at: deps.now() };
                deps.logger.info({ ...reaped, level }, "storage: the disk was short; removed build output from settled checkouts");
            }
            if (level !== "ok") {
                ({ space, level } = await relieve(deps, space, reapBelow, enough, empty));
            }
        }
        const moved = level !== state.level || reaped !== state.reaped || state.limitedBy?.drive !== space.limitedBy?.drive;
        state = {
            level,
            freeBytes: space.freeBytes,
            totalBytes: space.totalBytes,
            measuredAt: deps.now(),
            using: usingOf(
                await deps.lastScan().catch((error: Error) => {
                    deps.logger.warn({ err: error }, "storage: could not read the last scan for the disk warning");
                    return undefined;
                }),
            ),
            ...present({ limitedBy: space.limitedBy, reaped }),
        };
        if (pressureLevel(space, reapBelow) === "ok") {
            told = "ok";
        } else if ((level === "low" || level === "critical") && RANK[level] > RANK[told]) {
            told = level;
            deps.logger.warn({ level, freeBytes: space.freeBytes, totalBytes: space.totalBytes }, "storage: the history volume is nearly full");
            await deps.tell(level, state).catch((error: Error) => deps.logger.warn({ err: error }, "storage: could not tell the owner the disk is nearly full"));
        }
        if (moved) {
            deps.changed();
        }
    };
    return { tick, state: () => state };
};

// The one watch this daemon runs, for the route to read; undefined where no watch runs (a guest sharing the volume).
let active: DiskPressureWatch | undefined;
export const activeDiskPressure = (): DiskPressure => active?.state() ?? UNMEASURED;

// WHEN BUILDS WRITE LESS (2026-12-19). Three switches that cut what a Rust build puts on the disk (line tables only for debug
// info, no incremental cache, a layer of dependencies shared between checkouts) were the owner's to turn on; nobody had a
// reason to leave them off on a disk that was filling, and a debugger's missing locals or one big crate rebuilt whole are
// the price only a short disk should pay. So the sandbox turns them on by itself, from the one reading the watch keeps: the
// volume is under pressure, or small enough (a 200 GB disk holds ten Rust checkouts) or short enough (under 50 GB free
// whatever the fraction) that it soon will be. Unmeasured, where no watch runs, is not pressure.
const SMALL_VOLUME_BYTES = 200 * 1024 ** 3;
const SHORT_FREE_BYTES = 50 * 1024 ** 3;
export const underDiskPressure = (pressure: Pick<DiskPressure, "level" | "freeBytes" | "totalBytes" | "measuredAt">): boolean =>
    pressure.measuredAt > 0 && (pressure.level !== "ok" || pressure.totalBytes < SMALL_VOLUME_BYTES || pressure.freeBytes < SHORT_FREE_BYTES);

const EVERY_MS = 60_000;
const WARMUP_MS = 30_000;

export const startDiskPressureWatch = (deps: DiskPressureDeps): (() => void) => {
    const watch = createDiskPressureWatch(deps);
    active = watch;
    // allow(product-polling): free space on the history volume (statfs) has no push.
    const periodic = startPeriodic({
        warmupMs: WARMUP_MS,
        everyMs: EVERY_MS,
        run: watch.tick,
        onError: (error) => deps.logger.warn({ err: error }, "storage: the disk-pressure watch could not read the disk"),
    });
    return () => {
        periodic.dispose();
        if (active === watch) {
            active = undefined;
        }
    };
};
