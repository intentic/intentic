import { HostReserveSchema } from "@intentic/sandbox-contract/schemas/host-reserve";
import {
    ACT_AGAIN_MS,
    actDue,
    COMPACT_REQUEST_MIN_BYTES,
    compactWanted,
    type DiskAnswer,
    diskAnswer,
    type DriveReading,
    driveReadingOf,
    LIFT_AFTER_MS,
    liftMarginBytes,
    liftStep,
    newReserveState,
    type ReserveState,
    rejectStep,
    reserveFileOf,
    reserveGbOf,
    reserveSaid,
    restoredRejections,
    runnersOf,
    SETTLE_MS,
    withReserveGb,
    withRestored,
} from "./host-reserve-plan.js";

/* The reserve's decisions, pure: the room, whom to reject and when, when a rejection lifts, and what survives a restart.
   The numbers are omen's on 2026-12-08: C: 952.7 GB, docker_data.vhdx 459 GB on it and 397 GB used inside, 57.7 GB free. */

const GB = 1_000_000_000;
const GIB = 1024 ** 3;
const MIN = 60_000;
const DRIVE_TOTAL = 952.7 * GB;

const answer = (fields: Partial<DiskAnswer> & Record<string, unknown> = {}): DiskAnswer =>
    diskAnswer(
        JSON.stringify({
            engine: "dockerDesktop",
            state: "measured",
            level: "low",
            diskLevel: "ok",
            totalBytes: 516 * GB,
            availableBytes: 60 * GB,
            diskTotalBytes: 1081 * GB,
            diskAvailableBytes: 630 * GB,
            freeBytes: 684 * GB,
            host: { drive: "C:\\", freeBytes: 57.7 * GB, totalBytes: DRIVE_TOTAL, backingBytes: 459 * GB, sparse: true },
            ...fields,
        }),
    ) ?? expect.unreachable("the answer reads");

const omen = (free = 57.7 * GB, gb?: number): DriveReading =>
    driveReadingOf(answer({ host: { drive: "C:\\", freeBytes: free, totalBytes: DRIVE_TOTAL, backingBytes: 459 * GB, sparse: true } }), gb) ??
    expect.unreachable("omen's drive reads");

const OMEN = { slug: "runner-omen", bytes: 191 * GB };
const OMEN_RUNNER = { slug: "runner-omen-runner", bytes: 103 * GB };
const runners = [OMEN, OMEN_RUNNER];

const stateWith = (fields: Partial<ReserveState>): ReserveState => ({ ...newReserveState(), runners, ...fields });

describe("the reading", () => {
    test("the reserve is the owner's figure or a tenth of the drive, and the room is the free space above it plus the VHDX's slack", () => {
        const drive = omen();
        expect(drive.reserveBytes).toBe(Math.floor(DRIVE_TOTAL / 10));
        // Used inside is df's Used, 1081 − 684 = 397 GB: the VHDX holds 62 GB on C: it does not use.
        expect(drive.slackBytes).toBe(62 * GB);
        expect(drive.roomBytes).toBe(Math.floor(57.7 * GB - DRIVE_TOTAL / 10 + 62 * GB));
        expect(omen(57.7 * GB, 30).reserveBytes).toBe(30 * GIB);
        // Free space far under the reserve leaves no room, however much slack.
        expect(omen(10 * GB).roomBytes).toBe(0);
    });

    test("the room is never more than the engine's own disk still takes", () => {
        const drive = driveReadingOf(answer({ diskAvailableBytes: 5 * GB, host: { drive: "C:\\", freeBytes: 400 * GB, totalBytes: DRIVE_TOTAL, backingBytes: 459 * GB } }), undefined);
        expect(drive?.roomBytes).toBe(5 * GB);
    });

    test("no drive was read on a Linux host, an engine that is not running or an older answer without its host", () => {
        expect(driveReadingOf(answer({ host: undefined }), undefined)).toBeUndefined();
        expect(driveReadingOf(answer({ state: "stopped" }), undefined)).toBeUndefined();
        expect(driveReadingOf(undefined, undefined)).toBeUndefined();
    });

    test("the setting reads nonsense as unset, and the default is stored as its absence", () => {
        expect(reserveGbOf({ diskReserveGb: 120 })).toBe(120);
        expect(reserveGbOf({ diskReserveGb: -1 })).toBeUndefined();
        expect(reserveGbOf({ diskReserveGb: Number.NaN })).toBeUndefined();
        expect(reserveGbOf({})).toBeUndefined();
        expect(withReserveGb({ engineDiskRelief: false }, 200)).toEqual({ engineDiskRelief: false, diskReserveGb: 200 });
        expect(withReserveGb({ diskReserveGb: 200 }, undefined)).toEqual({});
        expect(reserveSaid(undefined, DRIVE_TOTAL)).toEqual({ amount: "88.7 GB", how: "the default: 10% of the drive, 50 GB at least" });
        expect(reserveSaid(120, undefined)).toEqual({ amount: "120 GB", how: "your setting" });
    });
});

describe("the runners", () => {
    test("each runner's footprint is its owner's total, images named as a sandbox counted under the same id, heaviest first", () => {
        const consumers = [
            { kind: "volume", what: "runner omen's history volume", bytes: 86.7 * GB, owner: { kind: "runner", id: "runner-omen" } },
            { kind: "volume", what: "runner omen-runner's history volume", bytes: 60 * GB, owner: { kind: "runner", id: "runner-omen-runner" } },
            { kind: "volume", what: "runner omen's Docker volume", bytes: 65.3 * GB, owner: { kind: "runner", id: "runner-omen" } },
            { kind: "images", what: "sandbox runner-omen's images", bytes: 20.8 * GB, owner: { kind: "sandbox", id: "runner-omen" } },
            { kind: "volume", what: "sandbox 82789f4106b4's history volume", bytes: 300 * GB, owner: { kind: "sandbox", id: "sandbox-82789f4106b4" } },
            { kind: "volume", what: "compose project runner-x's volume", bytes: 500 * GB, owner: { kind: "compose", id: "runner-x" } },
            { kind: "buildCache", what: "the build cache", bytes: 30 * GB },
        ];
        expect(runnersOf(answer({ consumers, consumersAt: 1 }))).toEqual([
            { slug: "runner-omen", bytes: Math.floor(86.7 * GB + 65.3 * GB + 20.8 * GB) },
            { slug: "runner-omen-runner", bytes: 60 * GB },
        ]);
        // ic's whole-measurement totals win over the dozen it names.
        const owners = [
            { kind: "runner", id: "runner-omen-runner", bytes: 103 * GB },
            { kind: "runner", id: "runner-omen", bytes: 191 * GB },
            { kind: "sandbox", id: "sandbox-82789f4106b4", bytes: 300 * GB },
        ];
        expect(runnersOf(answer({ consumers, owners, consumersAt: 1 }))).toEqual(runners);
        // Nothing measured yet is not "no runners".
        expect(runnersOf(answer({ consumers }))).toBeUndefined();
        expect(runnersOf(answer({ consumers: [], consumersAt: 1 }))).toEqual([]);
    });
});

describe("rejecting", () => {
    test("under the reserve, the heaviest runner not rejected yet goes, one per settle window, until none is left", () => {
        const drive = omen();
        const now = 10 * 60 * MIN;
        expect(rejectStep(stateWith({}), drive, now)).toEqual({ kind: "reject", runner: OMEN });
        const first = stateWith({ rejected: [{ slug: "runner-omen", since: now, reason: "r" }], rejectedAt: now });
        expect(rejectStep(first, drive, now + SETTLE_MS - 1)).toEqual({ kind: "settling" });
        expect(rejectStep(first, drive, now + SETTLE_MS)).toEqual({ kind: "reject", runner: OMEN_RUNNER });
        const both = stateWith({ rejected: [...first.rejected, { slug: "runner-omen-runner", since: now, reason: "r" }], rejectedAt: now });
        expect(rejectStep(both, drive, now + SETTLE_MS)).toEqual({ kind: "exhausted" });
        expect(rejectStep(stateWith({ runners: undefined }), drive, now)).toEqual({ kind: "unmeasured" });
        // Over the reserve nobody is rejected.
        expect(rejectStep(stateWith({}), omen(200 * GB), now)).toEqual({ kind: "none" });
    });

    test("clearing and trimming is due under the reserve, again only once the last is ACT_AGAIN_MS old", () => {
        expect(actDue(stateWith({}), omen(), 0)).toBe(true);
        expect(actDue(stateWith({ actedAt: 0 }), omen(), ACT_AGAIN_MS - 1)).toBe(false);
        expect(actDue(stateWith({ actedAt: 0 }), omen(), ACT_AGAIN_MS)).toBe(true);
        expect(actDue(stateWith({}), omen(200 * GB), 0)).toBe(false);
    });

    test("a compaction is asked once a stretch, only of a VHDX that is not sparse and holds a lot it does not use", () => {
        const dense = { ...omen(), sparse: false };
        expect(compactWanted(stateWith({}), dense)).toBe(true);
        expect(compactWanted(stateWith({ compactAsked: true }), dense)).toBe(false);
        expect(compactWanted(stateWith({}), omen())).toBe(false);
        expect(compactWanted(stateWith({}), { ...dense, sparse: undefined })).toBe(false);
        expect(compactWanted(stateWith({}), { ...dense, slackBytes: COMPACT_REQUEST_MIN_BYTES - 1 })).toBe(false);
        expect(compactWanted(stateWith({}), { ...dense, freeBytes: dense.reserveBytes })).toBe(false);
    });
});

describe("lifting", () => {
    const LAST = { slug: "runner-omen-runner", since: 1, reason: "r" };
    const rejected = [{ slug: "runner-omen", since: 0, reason: "r" }, LAST];
    const reserve = omen().reserveBytes;
    const roomy = omen(reserve + liftMarginBytes(reserve));

    test("a rejection lifts only after the drive has kept the reserve plus a margin free for the whole window, the last one first", () => {
        const state = stateWith({ rejected });
        const start = liftStep(state, roomy, 0);
        expect(start).toEqual({ roomySince: 0, lift: undefined });
        expect(liftStep({ ...state, roomySince: 0 }, roomy, LIFT_AFTER_MS - 1)).toEqual({ roomySince: 0, lift: undefined });
        // The window starts over for the next one.
        expect(liftStep({ ...state, roomySince: 0 }, roomy, LIFT_AFTER_MS)).toEqual({ roomySince: LIFT_AFTER_MS, lift: LAST });
    });

    test("back over the reserve but short of the margin, or a dip in the window, lifts nothing and starts the window over", () => {
        const state = stateWith({ rejected, roomySince: 0 });
        expect(liftStep(state, omen(reserve + 1), LIFT_AFTER_MS)).toEqual({ roomySince: undefined, lift: undefined });
        expect(liftStep(state, omen(reserve + liftMarginBytes(reserve) - 1), LIFT_AFTER_MS)).toEqual({ roomySince: undefined, lift: undefined });
        expect(liftMarginBytes(30 * GIB)).toBe(10 * GIB);
    });
});

describe("the file", () => {
    test("it is the contract's, names the rejections and the runners measured, and a restart reads the rejections back", () => {
        const state = stateWith({ rejected: [{ slug: "runner-omen", since: 5, reason: "C:\\ is short" }], measuredAt: 3 });
        const file = reserveFileOf(omen(), state, 7);
        expect(HostReserveSchema.parse(file)).toEqual(file);
        expect(file).toMatchObject({ v: 1, at: 7, drive: "C:\\", driveFreeBytes: Math.floor(57.7 * GB), roomBytes: omen().roomBytes, measuredAt: 3, runners });
        const restored = restoredRejections(JSON.stringify(file));
        expect(restored).toEqual(state.rejected);
        expect(withRestored(newReserveState(), restored)).toMatchObject({ rejected: state.rejected, rejectedAt: 5 });
        expect(restoredRejections(undefined)).toEqual([]);
        expect(restoredRejections("{not json")).toEqual([]);
        expect(reserveFileOf(omen(), newReserveState(), 7)).not.toHaveProperty("runners");
    });
});
