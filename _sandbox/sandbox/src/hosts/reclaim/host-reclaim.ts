import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { errnoCode, errorMessage } from "@intentic/base/errors";
import { COST_BYTES, type HostRoom, PERSON_RESERVE_BYTES } from "@intentic/constants/memory-room";
import { HOST_HEARTBEAT_MS } from "@intentic/sandbox-contract/protocol/doors/host-protocol";
import { hostMemoryLowBytes } from "@intentic/sandbox-contract/schemas/hosts";
import { GAINED_WORTH_BYTES, type MemoryReclaimRefusal, type MemoryReclaimResult, reclaimCameTo } from "@intentic/sandbox-contract/schemas/metrics";
import type { Logger } from "pino";
import type { PressureSnapshot } from "../../system/resources/cgroup.js";
import { opt } from "../../opt.js";
import type { HostSource } from "../../workload/readings/room-readings.js";

/* TARGETED CGROUP RECLAIM UNDER HOST PRESSURE (2026-11-26). When the host (the Windows PC this sandbox runs on) is
   under its low line, each sandbox reclaims from its own cgroup via `memory.reclaim` instead of waiting for the
   machine agent's blanket `drop_caches`, which throws away every sandbox's whole file cache. Each sandbox sees the same
   shortfall and must not reclaim the full amount: the target is split by own size × idleness, so an idle sandbox gives
   back more than one with turns running. Cold file cache is preferred (swappiness=0 when active, swappiness=200 when
   idle to let cold anon into zram). memory.pressure is watched: reclaim stops when the sandbox is stalling.

   WHAT WINDOWS GOT BACK, MEASURED ON ROG (2026-11-26, Windows under its low line at 1.3-3.6 GiB of 31.4). A 1 GiB
   `memory.reclaim` from this sandbox's cgroup took 0.4-1.1 s and raised the VM's MemFree by about 1 GiB, but almost all
   of it in blocks under 64 KiB, which free page reporting (page_reporting_order 5) cannot hand back, and the VM had
   used it again within 4-8 s; vmmemWSL and Windows' Available memory did not move beyond their second-to-second noise
   (±100 MiB) in the 30 s after, with or without `compact_memory` straight after the reclaim. So a reclaim's effect on
   the host is read back a settle later and logged, and one the host did not feel makes the next one wait longer
   (nextReclaimCooldown), as the machine agent's drops back off: the cache is not churned every minute for nothing.

   COLD WHILE TURNS RUN (2026-11-26, later). Read on rog that day, 5.95 of the VM's 6.07 GiB of file cache sat in
   sandbox containers' cgroups (this sandbox 4.56 GiB, 2.86 of it on the active list), so this reclaim reaches nearly all
   of it. But at swappiness=0 the kernel takes the inactive file list first and, past it, deactivates and takes the
   active list: the files the running turns are reading. So while turns run, a background reclaim asks for no more than
   the cgroup's inactive_file; an idle sandbox, with no turn to slow, is not held to it, nor is a person's press. */

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const CGROUP_RECLAIM = "/sys/fs/cgroup/memory.reclaim";

// At most one reclaim this often, and its effect on the host is read back this long after it: the host's reading arrives
// with each heartbeat, so two of them hold one taken at least a heartbeat after the reclaim.
export const RECLAIM_COOLDOWN_MS = 2 * HOST_HEARTBEAT_MS;

// How long the wait between reclaims can grow after reclaims the host did not feel (nextReclaimCooldown).
const MAX_RECLAIM_COOLDOWN_MS = 10 * 60_000;

// Memory pressure (PSI full avg10) above which reclaim is skipped: an active turn is stalling and reclaiming would
// make it worse.
export const PRESSURE_CEILING_PERCENT = 15;

// A sandbox smaller than this is not asked to reclaim: it has little to give and the overhead is not worth it.
const MIN_RECLAIM_SANDBOX_BYTES = 512 * MIB;

// The minimum reclaim target: below this the write is not worth the syscall.
const MIN_RECLAIM_BYTES = 8 * MIB;

// The maximum one pass reclaims, so a large idle sandbox does not freeze itself handing everything back at once.
const MAX_RECLAIM_BYTES = 2 * GIB;

// How many sandboxes the shortfall is assumed to be split across when weighting: the host has several tenants, each
// seeing the same shortfall. A sandbox that holds more of the VM's memory, or is more idle, takes a larger share.
// This is a divisor on the raw shortfall before weighting, not a count of actual sandboxes (which the sandbox cannot
// know). Two means: "assume at least one other tenant shares this host".
const ASSUMED_TENANTS = 2;

const gib = (bytes: number): string => `${(bytes / GIB).toFixed(2)} GiB`;
const mib = (bytes: number): string => `${Math.round(bytes / MIB)} MiB`;

export interface ReclaimReading {
    readonly memoryBytes: number | undefined;
    // memory.stat's file cache, where read: the cold part memory.reclaim takes first (inactive_file), and the rest.
    readonly memoryBreakdown?: { readonly inactiveFileCacheBytes?: number | undefined; readonly countedFileCacheBytes?: number | undefined } | undefined;
    readonly pressure: { readonly memory?: PressureSnapshot | undefined };
}

const tooSmall = (cgroup: ReclaimReading): boolean => cgroup.memoryBytes === undefined || cgroup.memoryBytes < MIN_RECLAIM_SANDBOX_BYTES;
const stallPercent = (cgroup: ReclaimReading): number => cgroup.pressure.memory?.full ?? 0;
const stalling = (cgroup: ReclaimReading): boolean => stallPercent(cgroup) >= PRESSURE_CEILING_PERCENT;

// Pure: how many bytes this sandbox should reclaim given the host shortfall, the sandbox's cgroup size, and whether
// it has active turns. Returns 0 when reclaim should not run.
export const reclaimTarget = (host: HostRoom, cgroup: ReclaimReading, activeTurns: number): number => {
    if (cgroup.memoryBytes === undefined || tooSmall(cgroup) || stalling(cgroup)) {
        return 0;
    }
    // The host's shortfall: how far it is below the low line.
    const lowLine = hostMemoryLowBytes(host.totalBytes);
    const shortfall = lowLine - host.availableBytes;
    if (shortfall <= 0) {
        return 0;
    }

    // Weight by size × idleness: a larger sandbox gives more, an idle one gives more.
    // Idleness: 1.0 when no turns run, 0.3 when turns are active (still reclaim, but less).
    const idleness = activeTurns > 0 ? 0.3 : 1.0;
    // The sandbox's share of the shortfall, weighted by its own size relative to a "full" sandbox (the host's total).
    // This is an approximation: the sandbox cannot know other tenants' sizes.
    const sizeWeight = Math.min(1, cgroup.memoryBytes / (host.totalBytes / ASSUMED_TENANTS));
    const share = (shortfall / ASSUMED_TENANTS) * sizeWeight * idleness;

    // Clamp to the reclaimable range, and with turns running to the cold file cache (COLD WHILE TURNS RUN, above).
    const cold = activeTurns > 0 ? cgroup.memoryBreakdown?.inactiveFileCacheBytes : undefined;
    const target = Math.min(MAX_RECLAIM_BYTES, cold ?? Number.POSITIVE_INFINITY, Math.max(0, share));
    return target < MIN_RECLAIM_BYTES ? 0 : Math.round(target);
};

// Pure: the wait before the next reclaim, after one that gave back `givenBytes` and saw the host's available memory move
// by `gainedBytes` a RECLAIM_COOLDOWN_MS later. The host gaining at least half of it brings the base pace back; less
// doubles the wait, up to MAX_RECLAIM_COOLDOWN_MS.
const nextReclaimCooldown = (cooldownMs: number, givenBytes: number, gainedBytes: number): number =>
    givenBytes > 0 && gainedBytes >= givenBytes / 2 ? RECLAIM_COOLDOWN_MS : Math.min(MAX_RECLAIM_COOLDOWN_MS, cooldownMs * 2);

/* A PERSON'S PRESS (2026-11-26, POST /system/memory/reclaim). The composer offers "Free memory" while the computer under
   this sandbox is what is short. A press is asked for, so it is not split across tenants nor scaled by idleness as the
   background pass is: it asks for what would take the host back to calm by the fleet advice's own measure (its reserve,
   a person's turn and two agents above it; runners/fleet-advice.ts), at least PRESS_MIN_BYTES so a press near the line
   still does something, at most MAX_RECLAIM_BYTES and never more than half of what this sandbox holds.

   A BUTTON THAT IS THERE WORKS (2026-12-28). "Free memory" was offered whenever the kernel took a reclaim at all, and the
   press then refused where this sandbox was stalling on memory: the owner pressed, waited, and read "Not now · this sandbox
   is short itself". So the offer asks what the press would come to (`worthPressing`): enough file cache to give, no stall,
   and no press that just came to nothing (PRESS_VAIN_MS). A stall that began since the offer was drawn no longer refuses
   the press either: it takes only the cold file cache, which nothing here is reading. A press asks for
   file cache alone, idle or not (where the kernel takes a swappiness): it is given back without a write, where pushing
   pages to swap is the slow part of a reclaim.

   AND ANSWERS AS SOON AS IT KNOWS (2026-12-28). It asked the host before it reclaimed (up to FRESH_PING_MS of
   hosts/host-memory.ts), reclaimed up to 2 GiB in one write, then always slept five seconds before reading the host again.
   Now the reclaim starts at once on the last heartbeat's figure while the host is asked beside it, goes in steps that end at
   PRESS_BUDGET_MS, and the host is read every PRESS_POLL_MS until it has what was given. */
const PRESS_MIN_BYTES = 512 * MIB;
const CALM_ABOVE_RESERVE_BYTES = PERSON_RESERVE_BYTES + 2 * COST_BYTES.agentRuntime;

// The file cache a press is offered for: on rog two fifths of what a reclaim freed got through to Windows
// (wsl-page-reporting.ts in @intentic/machine), so less than this would be lost in Windows' own noise of about 100 MiB.
const OFFER_MIN_BYTES = 256 * MIB;
// The stall a press is no longer offered at: well under PRESSURE_CEILING_PERCENT, since an offer on screen is as old as
// the composer's last read of it.
const OFFER_STALL_PERCENT = 5;
// How long no press is offered after one that came to nothing: the next would find the same.
export const PRESS_VAIN_MS = 10 * 60_000;

// The file cache a press may take: all of it, or while this sandbox stalls only the cold part. Undefined where the cgroup
// does not say.
const cacheToGive = (cgroup: ReclaimReading): number | undefined => {
    const cold = cgroup.memoryBreakdown?.inactiveFileCacheBytes;
    return cold === undefined || stalling(cgroup) ? cold : cold + (cgroup.memoryBreakdown?.countedFileCacheBytes ?? 0);
};

// Pure: whether a press would give enough to be worth offering, and cost this sandbox nothing it needs.
export const worthPressing = (cgroup: ReclaimReading): boolean =>
    !tooSmall(cgroup) && stallPercent(cgroup) < OFFER_STALL_PERCENT && (cacheToGive(cgroup) ?? (cgroup.memoryBytes ?? 0) / 2) >= OFFER_MIN_BYTES;

// Pure: how many bytes a press asks this cgroup for (above). `cgroup.memoryBytes` is read, so call it past tooSmall.
export const pressTarget = (host: HostRoom, cgroup: ReclaimReading): number => {
    const wanted = host.reserveBytes + CALM_ABOVE_RESERVE_BYTES - host.availableBytes;
    const bounded = Math.min(MAX_RECLAIM_BYTES, Math.max(PRESS_MIN_BYTES, wanted));
    return Math.round(Math.min(bounded, (cgroup.memoryBytes ?? 0) / 2, cacheToGive(cgroup) ?? Number.POSITIVE_INFINITY));
};

// A press reclaims in steps this large (135 ms each on a 6.8 server, 2026-12-28; a quarter of the 0.4-1.1 s a GiB took on
// rog) until it has its target or PRESS_BUDGET_MS is up: what is given by then is the answer, rather than a person waiting
// on a slow kernel.
export const PRESS_STEP_BYTES = 256 * MIB;
const PRESS_BUDGET_MS = 2_000;

// After a press the host is read this often, for at most PRESS_SETTLE_MS: free page reporting hands freed blocks to Windows
// after a delay of about two seconds, and the machine agent waits as long after a drop (wsl-cache-drop.ts SETTLE_MS).
const PRESS_POLL_MS = 500;
const PRESS_SETTLE_MS = 5_000;
// The answer is in once the host gained this share of what was given (past its own noise, GAINED_WORTH_BYTES) and its last
// reading rose by less than STILL_CLIMBING_BYTES: on rog about two fifths gets through, so half would never come.
const ARRIVED_SHARE = 0.25;
const STILL_CLIMBING_BYTES = 64 * MIB;

// Writes to this cgroup's files, and what the kernel's memory.reclaim takes here: a `swappiness=` key, a size alone, or no
// write at all. Asked once with a zero-byte reclaim, which a kernel without the key refuses with EINVAL.
interface Kernel {
    readonly write: (path: string, data: string) => Promise<void>;
    readonly takes: () => Promise<"swappiness" | "size" | "nothing">;
}

const kernelOver = (write: Kernel["write"]): Kernel => {
    let taken: ReturnType<Kernel["takes"]> | undefined;
    return {
        write,
        takes: () => {
            taken ??= write(CGROUP_RECLAIM, "0 swappiness=0").then(
                () => "swappiness",
                (error: unknown) => (UNWRITABLE.has(errnoCode(error) ?? "") ? "nothing" : "size"),
            );
            return taken;
        },
    };
};

// memory.reclaim answers EAGAIN when it took less than asked, measured 2026-11-26 on an empty cgroup: the pass still ran,
// so its effect is read and logged like a full one. A file that cannot be written at all (a kernel before 5.19 has none,
// a read-only cgroup mount refuses it) stays so for the daemon's life: reclaim turns itself off after saying so once,
// rather than warning every RECLAIM_COOLDOWN_MS for as long as the host is low.
const UNWRITABLE = new Set(["EACCES", "EPERM", "EROFS", "ENOENT"]);
type WriteOutcome = "full" | "partial" | "failed" | "unwritable";

const reclaimWrite = async (
    logger: Pick<Logger, "warn">,
    target: number,
    swappiness: number | undefined,
    write: Kernel["write"],
): Promise<WriteOutcome> => {
    try {
        await write(CGROUP_RECLAIM, swappiness === undefined ? `${target}` : `${target} swappiness=${swappiness}`);
        return "full";
    } catch (error) {
        const code = errnoCode(error);
        if (code === "EAGAIN") {
            return "partial";
        }
        const unwritable = code !== undefined && UNWRITABLE.has(code);
        logger.warn(
            { target: mib(target), error: errorMessage(error) },
            unwritable ? "host-reclaim: memory.reclaim cannot be written here; reclaim is off until the daemon restarts" : "host-reclaim: write failed",
        );
        return unwritable ? "unwritable" : "failed";
    }
};

export interface HostReclaimDeps {
    readonly hostSource: HostSource;
    readonly readCgroup: () => Promise<ReclaimReading>;
    // Optional fast path reading only memory.current after a reclaim write; falls back to readCgroup().memoryBytes.
    readonly readMemoryBytes?: () => Promise<number | undefined>;
    // How many agent turns are running in this sandbox right now.
    readonly activeTurns: () => number;
    readonly now?: () => number;
    readonly write?: (path: string, data: string) => Promise<void>;
    // How long a press goes on reading the host for what it gained; PRESS_SETTLE_MS unless a test says otherwise.
    readonly settleMs?: number;
}

export interface HostReclaim {
    // Called on each host heartbeat or resource sample; never throws.
    readonly tick: () => void;
    // For tests: one pass, awaitable.
    readonly pass: () => Promise<void>;
    // A person's press: one reclaim now, whatever the pace, answering what this sandbox let go and what the host had just
    // before and once it stopped gaining (PRESS_SETTLE_MS at most). Joins a press already underway; waits out a background
    // pass first.
    readonly press: () => Promise<MemoryReclaimResult>;
    // Whether to offer a press now: it would free memory, by the reading the press itself goes by (worthPressing).
    readonly offered: () => Promise<boolean>;
}

// A reclaim whose effect on the host is still to be read back.
interface Given {
    readonly at: number;
    readonly hostBefore: number;
    readonly bytes: number;
}

// The host a settle after the last reclaim, logged; answers the wait before the next reclaim (nextReclaimCooldown), or
// `cooldownMs` unchanged when the host cannot be read.
const readBack = async (
    logger: Pick<Logger, "info">,
    hostSource: HostSource,
    last: Given,
    cooldownMs: number,
    now: number,
): Promise<number> => {
    const host = await hostSource();
    if (host === undefined) {
        return cooldownMs;
    }
    const gained = host.availableBytes - last.hostBefore;
    const next = nextReclaimCooldown(cooldownMs, last.bytes, gained);
    logger.info(
        { given: mib(last.bytes), hostBefore: gib(last.hostBefore), hostAfter: gib(host.availableBytes), hostGained: mib(gained), nextReclaimInS: next / 1000 },
        `host-reclaim: ${Math.round((now - last.at) / 1000)} s after this sandbox gave back ${mib(last.bytes)}, the host had ${gib(host.availableBytes)} available (${gib(last.hostBefore)} before); the next reclaim waits ${next / 1000} s`,
    );
    return next;
};

interface Asked {
    readonly host: HostRoom;
    readonly cgroup: ReclaimReading;
    readonly turns: number;
    readonly target: number;
    // How hard cold anonymous pages are pushed to swap where the kernel lets a reclaim say: 0 takes file cache alone.
    readonly swappiness: number;
    // Set for a press: the target in steps of this size, ended by `until` whatever is left of it.
    readonly steps?: { readonly bytes: number; readonly now: () => number; readonly until: number } | undefined;
}

// Writes `target` to memory.reclaim, whole or in steps; answers how the last write went and what the full ones asked for.
const reclaimWrites = async (
    logger: Pick<Logger, "warn">,
    { target, steps }: Pick<Asked, "target" | "steps">,
    swappiness: number | undefined,
    write: Kernel["write"],
): Promise<{ readonly outcome: WriteOutcome; readonly taken: number }> => {
    let taken = 0;
    let outcome: WriteOutcome = "full";
    while (outcome === "full" && taken < target && (taken === 0 || steps === undefined || steps.now() < steps.until)) {
        const step = Math.min(target - taken, steps?.bytes ?? target);
        outcome = await reclaimWrite(logger, step, swappiness, write);
        taken += outcome === "full" ? step : 0;
    }
    return { outcome, taken };
};

// One reclaim of `asked.target` from this cgroup, logged with the cgroup before and after; answers how it went and what
// it gave back (at least what the full writes asked for, whatever else filled the cgroup meanwhile).
const reclaimOnce = async (
    logger: Pick<Logger, "info" | "warn">,
    asked: Asked,
    readMemoryBytes: () => Promise<number | undefined>,
    kernel: Kernel,
): Promise<{ readonly outcome: WriteOutcome; readonly bytes: number }> => {
    const { host, cgroup, turns, target } = asked;
    const swappiness = (await kernel.takes()) === "swappiness" ? asked.swappiness : undefined;
    const { outcome, taken } = await reclaimWrites(logger, asked, swappiness, kernel.write);
    // Nothing written, or nothing it took: a press whose later step failed still gave what the steps before it did.
    if (taken === 0 && outcome !== "partial") {
        return { outcome, bytes: 0 };
    }
    const beforeBytes = cgroup.memoryBytes ?? 0;
    const afterBytes = (await readMemoryBytes()) ?? 0;
    const freed = Math.max(0, beforeBytes - afterBytes);
    logger.info(
        {
            hostAvailable: gib(host.availableBytes),
            hostTotal: gib(host.totalBytes),
            lowLine: gib(hostMemoryLowBytes(host.totalBytes)),
            target: mib(target),
            before: mib(beforeBytes),
            after: mib(afterBytes),
            freed: mib(freed),
            partial: outcome === "partial",
            swappiness,
            activeTurns: turns,
        },
        `host-reclaim: reclaimed ${mib(freed)} (target ${mib(target)}${outcome === "partial" ? ", the kernel found no more to take" : ""}) from this sandbox's cgroup; host had ${gib(host.availableBytes)} of ${gib(host.totalBytes)} available`,
    );
    return { outcome: taken > 0 && outcome !== "partial" ? "full" : outcome, bytes: Math.max(freed, taken) };
};

// The host after a press gave back `givenBytes`: read every PRESS_POLL_MS until that arrived (ARRIVED_SHARE), or the settle
// is over. Undefined where it stopped answering.
const hostAfterPress = async (deps: HostReclaimDeps, now: () => number, before: number, givenBytes: number): Promise<HostRoom | undefined> => {
    const settleMs = deps.settleMs ?? PRESS_SETTLE_MS;
    const until = now() + settleMs;
    const arrived = before + Math.max(GAINED_WORTH_BYTES, givenBytes * ARRIVED_SHARE);
    let last = before;
    // allow(product-polling): Windows' available memory is another machine's and nothing announces it moving; only while a person's press waits on its answer, bounded by PRESS_SETTLE_MS.
    for (;;) {
        await sleep(Math.min(PRESS_POLL_MS, settleMs));
        const host = await deps.hostSource({ fresh: true });
        if (host === undefined || now() >= until || (host.availableBytes >= arrived && host.availableBytes - last < STILL_CLIMBING_BYTES)) {
            return host;
        }
        last = host.availableBytes;
    }
};

const refused = (why: MemoryReclaimRefusal): MemoryReclaimResult => ({ outcome: "refused", why });

// One press, from the reclaim started now to the host having what it gained (HostReclaim.press); `unwritable` when it found
// that memory.reclaim cannot be written here, which turns reclaim off as a background pass finding it would.
const pressOnce = async (
    logger: Pick<Logger, "info" | "warn">,
    deps: HostReclaimDeps,
    kernel: Kernel,
    now: () => number,
): Promise<{ readonly result: MemoryReclaimResult; readonly unwritable: boolean }> => {
    // Asked beside the reclaim, not before it: what it frees reaches the host only a couple of seconds later, and the
    // heartbeat's figure is enough to size it by.
    const asked = deps.hostSource({ fresh: true });
    const [beat, cgroup] = await Promise.all([deps.hostSource(), deps.readCgroup()]);
    const host = beat ?? (await asked);
    if (host === undefined) {
        return { result: refused("no-host"), unwritable: false };
    }
    if (tooSmall(cgroup)) {
        return { result: refused("small"), unwritable: false };
    }
    const readAfter = deps.readMemoryBytes ?? (async () => (await deps.readCgroup()).memoryBytes);
    const steps = { bytes: PRESS_STEP_BYTES, now, until: now() + PRESS_BUDGET_MS };
    const { outcome, bytes } = await reclaimOnce(
        logger,
        { host, cgroup, turns: deps.activeTurns(), target: pressTarget(host, cgroup), swappiness: 0, steps },
        readAfter,
        kernel,
    );
    if (outcome === "unwritable") {
        return { result: refused("unsupported"), unwritable: true };
    }
    if (outcome === "failed") {
        throw new Error("the kernel refused this sandbox's reclaim; the daemon's log says why");
    }
    const before = (await asked) ?? host;
    const after = bytes === 0 ? before : await hostAfterPress(deps, now, before.availableBytes, bytes);
    logger.info(
        { given: mib(bytes), hostBefore: gib(before.availableBytes), hostAfter: after === undefined ? undefined : gib(after.availableBytes) },
        `host-reclaim: a person asked; this sandbox gave back ${mib(bytes)}, and ${host.name} had ${gib(before.availableBytes)} available before and ${after === undefined ? "did not answer" : gib(after.availableBytes)} after`,
    );
    return {
        result: {
            outcome: "reclaimed",
            givenBytes: Math.round(bytes),
            host: { name: host.name, beforeBytes: Math.round(before.availableBytes), ...opt("afterBytes", after === undefined ? undefined : Math.round(after.availableBytes)) },
        },
        unwritable: false,
    };
};

export const startHostReclaim = (logger: Pick<Logger, "info" | "warn">, deps: HostReclaimDeps): HostReclaim => {
    const now = deps.now ?? Date.now;
    const kernel = kernelOver(deps.write ?? ((path, data) => writeFile(path, data)));
    let lastReclaimAt = Number.NEGATIVE_INFINITY;
    let cooldownMs = RECLAIM_COOLDOWN_MS;
    let given: Given | undefined;
    let off = false;
    let underway: Promise<void> | undefined;

    const attempt = async (): Promise<void> => {
        if (given !== undefined) {
            if (now() - given.at < RECLAIM_COOLDOWN_MS) {
                return;
            }
            const last = given;
            given = undefined;
            cooldownMs = await readBack(logger, deps.hostSource, last, cooldownMs, now());
        }
        if (off || now() - lastReclaimAt < cooldownMs) {
            return;
        }

        // Read the host's state; no host means no Windows reading, so plain Linux: untouched.
        const host = await deps.hostSource();
        if (host === undefined) {
            return;
        }
        if (host.availableBytes >= hostMemoryLowBytes(host.totalBytes)) {
            cooldownMs = RECLAIM_COOLDOWN_MS;
            return;
        }

        const cgroup = await deps.readCgroup();
        const turns = deps.activeTurns();
        const target = reclaimTarget(host, cgroup, turns);
        if (target === 0) {
            return;
        }
        lastReclaimAt = now();
        const readAfter = deps.readMemoryBytes ?? (async () => (await deps.readCgroup()).memoryBytes);
        // Prefer cold file cache when active (swappiness=0); let cold anon into zram when idle (swappiness=200).
        const { outcome, bytes } = await reclaimOnce(logger, { host, cgroup, turns, target, swappiness: turns > 0 ? 0 : 200 }, readAfter, kernel);
        off = outcome === "unwritable";
        if (outcome === "full" || outcome === "partial") {
            given = { at: lastReclaimAt, hostBefore: host.availableBytes, bytes };
        }
    };

    const pass = async (): Promise<void> => {
        try {
            await attempt();
        } catch (error) {
            logger.warn({ error: errorMessage(error) }, "host-reclaim: unexpected failure");
        }
    };

    // A press joins one underway, and starts after a background pass underway; the pass waits its cooldown from it.
    let pressing: Promise<MemoryReclaimResult> | undefined;
    // Until when no press is offered: the last one came to nothing.
    let vainUntil = Number.NEGATIVE_INFINITY;
    const pressed = async (): Promise<MemoryReclaimResult> => {
        if (underway !== undefined) {
            await underway;
        }
        if (off) {
            return refused("unsupported");
        }
        lastReclaimAt = now();
        given = undefined;
        const { result, unwritable } = await pressOnce(logger, deps, kernel, now);
        off ||= unwritable;
        const cameTo = reclaimCameTo(result);
        vainUntil = cameTo === "nothing" || cameTo === "unfelt" ? now() + PRESS_VAIN_MS : Number.NEGATIVE_INFINITY;
        return result;
    };

    return {
        pass,
        tick: () => {
            if (underway !== undefined || pressing !== undefined) {
                return;
            }
            underway = pass().finally(() => {
                underway = undefined;
            });
        },
        press: () => {
            pressing ??= pressed().finally(() => {
                pressing = undefined;
            });
            return pressing;
        },
        offered: async () => !off && now() >= vainUntil && (await kernel.takes()) !== "nothing" && worthPressing(await deps.readCgroup()),
    };
};
