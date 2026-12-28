import type { HostRoom } from "@intentic/constants/memory-room";
import { recordingLogger } from "../../harness/route-fakes.testing.js";
import {
    PRESS_STEP_BYTES,
    PRESS_VAIN_MS,
    PRESSURE_CEILING_PERCENT,
    pressTarget,
    RECLAIM_COOLDOWN_MS,
    type ReclaimReading,
    reclaimTarget,
    startHostReclaim,
    worthPressing,
} from "./host-reclaim.js";

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

// A 32 GiB host (rog): low line is max(1.5 GiB, 10% of 32) = 3.2 GiB.
const host = (availableGib: number, totalGib = 32): HostRoom => ({
    name: "rog",
    availableBytes: availableGib * GIB,
    totalBytes: totalGib * GIB,
    reserveBytes: Math.max(1.5 * GIB, 0.1 * totalGib * GIB),
});

const cgroup = (memoryGib: number, pressureFull = 0): ReclaimReading => ({
    memoryBytes: memoryGib * GIB,
    pressure: { memory: { some: pressureFull / 2, full: pressureFull } },
});

// Its file cache, by the cold part and the rest.
const withCold = (reading: ReclaimReading, coldGib: number, warmGib = 0): ReclaimReading => ({
    ...reading,
    memoryBreakdown: { inactiveFileCacheBytes: coldGib * GIB, countedFileCacheBytes: warmGib * GIB },
});

// Host at 1 GiB of 32: a 2.2 GiB shortfall, of which a 16 GiB sandbox's share is 1.1 GiB idle and 0.33 GiB with turns running.
test.each<[string, HostRoom, ReclaimReading, number, number]>([
    ["a host above its low line", host(4), cgroup(16), 0, 0],
    ["an idle sandbox's share", host(1), cgroup(16), 0, 1.1],
    ["less while turns run", host(1), cgroup(16), 2, 0.33],
    ["a smaller sandbox's share", host(1), cgroup(4), 0, 0.275],
    ["never more than 2 GiB a pass", host(1, 128), cgroup(64), 0, 2],
    ["with turns running, no more than the cold file cache", host(1), withCold(cgroup(16), 0.2), 2, 0.2],
    ["idle, not held to the cold cache", host(1), withCold(cgroup(16), 0.2), 0, 1.1],
    ["more cold cache than the share", host(1), withCold(cgroup(16), 4), 2, 0.33],
    ["almost no cold cache: not worth the write", host(1), withCold(cgroup(16), 4 / 1024), 2, 0],
    ["a sandbox too small to give anything", host(1), cgroup(0.3), 0, 0],
    ["a sandbox stalling on memory itself", host(1), cgroup(16, PRESSURE_CEILING_PERCENT), 0, 0],
    ["just under the pressure ceiling", host(1), cgroup(16, PRESSURE_CEILING_PERCENT - 1), 0, 1.1],
    ["no memory reading", host(1), { memoryBytes: undefined, pressure: {} }, 0, 0],
])("a pass asks for %s", (_what, room, reading, turns, gibs) => {
    expect(reclaimTarget(room, reading, turns)).toBe(Math.round(gibs * GIB));
});

// A failure the way Node reports one from a write to a cgroup file: an Error carrying its errno code.
const errno = (code: string): Error => Object.assign(new Error(`${code}: write`), { code });

const harness = (opts: {
    hostRoom?: HostRoom | undefined;
    cgroupReading?: ReclaimReading;
    activeTurns?: number;
    swappinessProbeSucceeds?: boolean;
    // The reclaim write (not the probe) fails with this errno code.
    writeFails?: string;
    // What the host reads once the reclaim was written: what it got back.
    hostAfterWrite?: HostRoom;
    // How long each reclaim write takes.
    writeMs?: number;
}) => {
    let clock = 1_800_000_000_000;
    let hostRoom = opts.hostRoom;
    const writes: { path: string; data: string }[] = [];
    // Whether each read of the host asked it now (a press) or took its last heartbeat (a background pass).
    const hostAsks: boolean[] = [];
    const { logger, lines } = recordingLogger();

    const writeFn = async (path: string, data: string): Promise<void> => {
        // Swappiness probe: "0 swappiness=0" on the reclaim path.
        if (data === "0 swappiness=0") {
            if (opts.swappinessProbeSucceeds === false) {
                throw errno("EINVAL");
            }
            return;
        }
        writes.push({ path, data });
        clock += opts.writeMs ?? 0;
        if (opts.writeFails !== undefined) {
            throw errno(opts.writeFails);
        }
        hostRoom = opts.hostAfterWrite ?? hostRoom;
    };

    // The cgroup reading returned after reclaim has less memory (simulate the reclaim effect).
    let readCount = 0;
    const reading = opts.cgroupReading ?? cgroup(5);
    const afterReading: ReclaimReading = {
        ...reading,
        memoryBytes: reading.memoryBytes !== undefined ? Math.max(0, reading.memoryBytes - 200 * MIB) : undefined,
    };

    const reclaim = startHostReclaim(logger, {
        hostSource: async (options) => {
            hostAsks.push(options?.fresh === true);
            return hostRoom;
        },
        readCgroup: async () => {
            readCount += 1;
            return readCount <= 1 ? reading : afterReading;
        },
        activeTurns: () => opts.activeTurns ?? 0,
        now: () => clock,
        write: writeFn,
        settleMs: 0,
    });

    return {
        reclaim,
        writes,
        hostAsks,
        lines,
        advance: (ms: number) => void (clock += ms),
        setHost: (room: HostRoom) => void (hostRoom = room),
    };
};

// Cold anonymous pages of an idle sandbox may go to zram; a running turn's may not; an older kernel takes no such key.
test.each([
    { activeTurns: 0, swappinessProbeSucceeds: true, written: /^\d+ swappiness=200$/u },
    { activeTurns: 2, swappinessProbeSucceeds: true, written: /^\d+ swappiness=0$/u },
    { activeTurns: 0, swappinessProbeSucceeds: false, written: /^\d+$/u },
])("a pass with $activeTurns turns running writes $written", async ({ written, ...given }) => {
    const run = harness({ hostRoom: host(2), ...given });
    await run.reclaim.pass();
    expect(run.writes).toEqual([{ path: "/sys/fs/cgroup/memory.reclaim", data: expect.stringMatching(written) }]);
});

test("a reclaim is read back on the host a settle later, and one the host did not feel doubles the wait", async () => {
    const run = harness({ hostRoom: host(2), cgroupReading: cgroup(5), swappinessProbeSucceeds: true });
    await run.reclaim.pass();
    expect(run.writes).toHaveLength(1);
    // Within the settle: nothing, not even the read-back.
    run.advance(RECLAIM_COOLDOWN_MS - 1);
    await run.reclaim.pass();
    expect(run.writes).toHaveLength(1);
    expect(run.lines).toHaveLength(1);
    // A settle later the host has not moved: the read-back says so, and the next reclaim waits twice as long.
    run.advance(1);
    await run.reclaim.pass();
    expect(run.writes).toHaveLength(1);
    expect(run.lines[1]).toMatchObject({ hostGained: "0 MiB", nextReclaimInS: (2 * RECLAIM_COOLDOWN_MS) / 1000 });
    run.advance(RECLAIM_COOLDOWN_MS);
    await run.reclaim.pass();
    expect(run.writes).toHaveLength(2);
});

test("a reclaim the host felt keeps the base pace", async () => {
    const run = harness({ hostRoom: host(2), cgroupReading: cgroup(5), swappinessProbeSucceeds: true });
    await run.reclaim.pass();
    run.setHost(host(2.5));
    run.advance(RECLAIM_COOLDOWN_MS);
    await run.reclaim.pass();
    // Still under the low line, the base pace has passed: this same pass reclaimed again.
    expect(run.writes).toHaveLength(2);
});

test("the host climbing back over its line ends the spell without another reclaim", async () => {
    const run = harness({ hostRoom: host(2), cgroupReading: cgroup(5), swappinessProbeSucceeds: true });
    await run.reclaim.pass();
    run.setHost(host(5));
    run.advance(RECLAIM_COOLDOWN_MS);
    await run.reclaim.pass();
    run.advance(RECLAIM_COOLDOWN_MS);
    await run.reclaim.pass();
    expect(run.writes).toHaveLength(1);
});

test("EAGAIN (the kernel took less than asked) is a partial reclaim, logged like a full one", async () => {
    const run = harness({ hostRoom: host(2), cgroupReading: cgroup(5), writeFails: "EAGAIN" });
    await run.reclaim.pass();
    expect(run.writes).toHaveLength(1);
    expect(run.lines).toMatchObject([{ level: "info", freed: "200 MiB", partial: true }]);
});

test("a write that fails for a passing reason is warned and tried again after the cooldown", async () => {
    const run = harness({ hostRoom: host(2), cgroupReading: cgroup(5), writeFails: "EIO" });
    await run.reclaim.pass();
    expect(run.lines).toMatchObject([{ level: "warn", error: "EIO: write" }]);
    run.advance(RECLAIM_COOLDOWN_MS);
    await run.reclaim.pass();
    expect(run.writes).toHaveLength(2);
});

test("memory.reclaim that cannot be written turns reclaim off after one warning", async () => {
    const run = harness({ hostRoom: host(2), cgroupReading: cgroup(5), writeFails: "EACCES" });
    await run.reclaim.pass();
    expect(run.lines).toMatchObject([{ level: "warn" }]);
    run.advance(RECLAIM_COOLDOWN_MS * 10);
    await run.reclaim.pass();
    expect(run.writes).toHaveLength(1);
    expect(run.lines).toHaveLength(1);
});

test("tick does not overlap with a pass already underway", async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    let wrote: ((data: string) => void) | undefined;
    const written = new Promise<string>((resolve) => {
        wrote = resolve;
    });
    let hostReads = 0;
    const writes: string[] = [];
    const reclaim = startHostReclaim(recordingLogger().logger, {
        hostSource: async () => {
            hostReads += 1;
            await held;
            return host(2);
        },
        readCgroup: async () => cgroup(5),
        activeTurns: () => 0,
        write: async (_path, data) => {
            if (data === "0 swappiness=0") {
                return;
            }
            writes.push(data);
            wrote?.(data);
        },
    });
    reclaim.tick();
    reclaim.tick();
    reclaim.tick();
    // A pass reaches the host source synchronously, so the two later ticks would have read it too had they started.
    expect(hostReads).toBe(1);
    release?.();
    await written;
    expect(writes).toHaveLength(1);
});

// --- a person's press (POST /system/memory/reclaim) ---

test("a press asks for what would take the host back to calm, within its bounds and half of what the sandbox holds", () => {
    // 3.2 GiB line + 3 GiB for a person's turn and two agents - 3.5 GiB available: 2.7 GiB, capped at 2 GiB.
    expect(pressTarget(host(3.5), cgroup(5))).toBe(2 * GIB);
    // A host already past calm still gets the floor, so a press does something.
    expect(pressTarget(host(10), cgroup(5))).toBe(512 * MIB);
    // Never more than half of what this sandbox holds, nor than its file cache.
    expect(pressTarget(host(2), cgroup(2))).toBe(GIB);
    expect(pressTarget(host(2), withCold(cgroup(5), 0.5, 0.25))).toBe(0.75 * GIB);
    // Stalling on memory itself, only the part nothing has read lately.
    expect(pressTarget(host(2), withCold(cgroup(5, PRESSURE_CEILING_PERCENT), 0.5, 0.25))).toBe(0.5 * GIB);
});

test.each<[string, ReclaimReading, boolean]>([
    ["file cache to give", withCold(cgroup(5), 0.2, 0.1), true],
    ["too little of it for Windows to feel", withCold(cgroup(5), 0.1, 0.1), false],
    ["a sandbox beginning to stall on memory", withCold(cgroup(5, 5), 2), false],
    ["a sandbox too small to give anything", withCold(cgroup(0.4), 0.3), false],
    ["a cgroup that does not say what its cache is", cgroup(5), true],
])("a press is offered by what it would come to: %s", (_what, reading, offered) => {
    expect(worthPressing(reading)).toBe(offered);
});

test("a press reclaims now, above the line a background pass waits for, and says what the host had before and after", async () => {
    const run = harness({ hostRoom: host(3.5), cgroupReading: cgroup(5), swappinessProbeSucceeds: true, hostAfterWrite: host(4.7) });
    // The background pass leaves a host above its line alone...
    await run.reclaim.pass();
    expect(run.writes).toEqual([]);
    // ...a person's press does not.
    expect(await run.reclaim.press()).toEqual({
        outcome: "reclaimed",
        givenBytes: pressTarget(host(3.5), cgroup(5)),
        host: { name: "rog", beforeBytes: 3.5 * GIB, afterBytes: Math.round(4.7 * GIB) },
    });
    // In steps, file cache alone though no turn runs: nothing is pushed to swap while a person waits.
    expect(run.writes.map(({ data }) => data)).toEqual(Array.from({ length: (2 * GIB) / PRESS_STEP_BYTES }, () => `${PRESS_STEP_BYTES} swappiness=0`));
    // The pass's heartbeat; then the host asked now for the figure before, its heartbeat to size by, and asked again after.
    expect(run.hostAsks).toEqual([false, true, false, true]);
});

test("a press on a slow kernel answers with what it freed by the end of its budget", async () => {
    const run = harness({ hostRoom: host(3.5), cgroupReading: cgroup(5), hostAfterWrite: host(4.7), writeMs: 900 });
    expect(await run.reclaim.press()).toMatchObject({ outcome: "reclaimed", givenBytes: 3 * PRESS_STEP_BYTES });
    expect(run.writes).toHaveLength(3);
});

test("a press answers once the host has what was freed, not after a fixed wait", async () => {
    // Asked for the figure before, then read after: noise, still climbing, then level with two fifths of the 2 GiB given.
    const readings = [host(3.5), host(3.58), host(4.28), host(4.3)];
    const reclaim = startHostReclaim(recordingLogger().logger, {
        hostSource: async (options) => (options?.fresh === true ? readings.shift() : host(3.5)),
        readCgroup: async () => withCold(cgroup(5), 2),
        activeTurns: () => 0,
        write: async () => undefined,
        settleMs: 60_000,
    });
    expect(await reclaim.press()).toMatchObject({ host: { beforeBytes: 3.5 * GIB, afterBytes: Math.round(4.3 * GIB) } });
    expect(readings).toEqual([]);
});

test("a press is offered until one comes to nothing, and again PRESS_VAIN_MS later", async () => {
    const felt = harness({ hostRoom: host(2), cgroupReading: withCold(cgroup(5), 2), hostAfterWrite: host(3) });
    expect(await felt.reclaim.offered()).toBe(true);
    await felt.reclaim.press();
    expect(await felt.reclaim.offered()).toBe(true);
    const unfelt = harness({ hostRoom: host(2), cgroupReading: withCold(cgroup(5), 2) });
    await unfelt.reclaim.press();
    expect(await unfelt.reclaim.offered()).toBe(false);
    unfelt.advance(PRESS_VAIN_MS);
    expect(await unfelt.reclaim.offered()).toBe(true);
});

// 2026-12-28: "Free memory" was on the composer, and pressing it answered "Not now · this sandbox is short itself".
test("a press that lands in a stall is not refused: it takes the cold file cache, and none where there is none", async () => {
    const stalling = harness({ hostRoom: host(2), cgroupReading: withCold(cgroup(5, PRESSURE_CEILING_PERCENT), 0.5, 2) });
    expect(await stalling.reclaim.press()).toMatchObject({ outcome: "reclaimed", givenBytes: 0.5 * GIB });
    const nothingCold = harness({ hostRoom: host(2), cgroupReading: withCold(cgroup(5, PRESSURE_CEILING_PERCENT), 0, 2) });
    expect(await nothingCold.reclaim.press()).toMatchObject({ outcome: "reclaimed", givenBytes: 0 });
    expect(nothingCold.writes).toEqual([]);
});

test("a press says why it did nothing: no host to give to, or too little to give", async () => {
    expect(await harness({ hostRoom: undefined }).reclaim.press()).toEqual({ outcome: "refused", why: "no-host" });
    expect(await harness({ hostRoom: host(2), cgroupReading: { memoryBytes: undefined, pressure: {} } }).reclaim.press()).toEqual({ outcome: "refused", why: "small" });
    expect(await harness({ hostRoom: host(2), cgroupReading: cgroup(0.3) }).reclaim.press()).toEqual({ outcome: "refused", why: "small" });
});

test("a press that finds memory.reclaim unwritable says so, and turns reclaim off for good", async () => {
    const run = harness({ hostRoom: host(2), cgroupReading: cgroup(5), writeFails: "EACCES" });
    expect(await run.reclaim.offered()).toBe(true);
    expect(await run.reclaim.press()).toEqual({ outcome: "refused", why: "unsupported" });
    expect(await run.reclaim.offered()).toBe(false);
    expect(await run.reclaim.press()).toEqual({ outcome: "refused", why: "unsupported" });
    expect(run.writes).toHaveLength(1);
});

test("a press that fails for a passing reason throws, so the person hears it failed", async () => {
    const run = harness({ hostRoom: host(2), cgroupReading: cgroup(5), writeFails: "EIO" });
    await expect(run.reclaim.press()).rejects.toThrow("the kernel refused this sandbox's reclaim");
    expect(await run.reclaim.offered()).toBe(true);
});

test("two presses at once are one reclaim, and the background pass waits its cooldown from it", async () => {
    const run = harness({ hostRoom: host(2), cgroupReading: cgroup(5), swappinessProbeSucceeds: true });
    const [first, second] = await Promise.all([run.reclaim.press(), run.reclaim.press()]);
    expect(second).toEqual(first);
    const steps = pressTarget(host(2), cgroup(5)) / PRESS_STEP_BYTES;
    expect(run.writes).toHaveLength(steps);
    await run.reclaim.pass();
    expect(run.writes).toHaveLength(steps);
    run.advance(RECLAIM_COOLDOWN_MS);
    await run.reclaim.pass();
    expect(run.writes).toHaveLength(steps + 1);
});

test("a press is never offered where memory.reclaim cannot be written, before anyone found out by pressing", async () => {
    const writes: string[] = [];
    const reclaim = startHostReclaim(recordingLogger().logger, {
        hostSource: async () => host(2),
        readCgroup: async () => withCold(cgroup(5), 2),
        activeTurns: () => 0,
        write: async (_path, data) => {
            writes.push(data);
            throw errno("EROFS");
        },
    });
    expect(await reclaim.offered()).toBe(false);
    expect(await reclaim.offered()).toBe(false);
    expect(writes).toEqual(["0 swappiness=0"]);
});
