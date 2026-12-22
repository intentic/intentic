import { CI_DISK_STALE_MS, type CiDisk, type CiDiskReport } from "@intentic/sandbox-contract/schemas/ci-disk";
import { hostConnectionKey } from "@intentic/sandbox-contract/schemas/hosts";
import { type CiDiskBeat, ciDiskBeats, type CiDiskNotice, ciDiskOnRoster, type CiDiskRecord, createCiDiskWatch, troubleIn } from "./ci-disk-watch.js";

/* What the owner is told of a computer whose CI disk is not kept. The computer's clock is five hours ahead of the
   sandbox's throughout: everything is judged by how long ago the computer says it was. */

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse("2026-12-22T12:00:00Z");
const THERE = NOW + 5 * HOUR;
const GB = 1e9;

const iso = (minutesAgo: number): string => new Date(THERE - minutesAgo * MIN).toISOString();

const report = (over: Partial<CiDiskReport> = {}): CiDiskReport => ({
    version: "1.480.0",
    at: iso(0),
    drive: "C:",
    freeBytes: 271 * GB,
    totalBytes: 953 * GB,
    lineBytes: 143 * GB,
    holdBytes: 48 * GB,
    held: false,
    leftAlone: ["2 sandbox volumes"],
    ...over,
});

const disk = (over?: Partial<CiDiskReport>, reportAgeMs = 0): CiDisk => ({
    drive: "C:",
    freeBytes: 271 * GB,
    totalBytes: 953 * GB,
    ...(over === undefined ? {} : { report: report(over), reportAgeMs }),
});

const watching = (kept: Record<string, CiDiskRecord> = {}) => {
    const clock = { now: NOW };
    const notices: CiDiskNotice[] = [];
    const written: Record<string, CiDiskRecord>[] = [];
    let changes = 0;
    let beats: readonly CiDiskBeat[] = [];
    let enrolled = true;
    const watch = createCiDiskWatch({
        store: { read: async () => kept, write: async (records) => void written.push({ ...records }) },
        tell: async (notice) => void notices.push(notice),
        beats: () => beats,
        enrolled: async () => enrolled,
        changed: () => void (changes += 1),
        logger: { info: () => undefined, warn: () => undefined },
        now: () => clock.now,
    });
    return {
        watch,
        clock,
        notices,
        written,
        changes: () => changes,
        revoke: () => void (enrolled = false),
        away: () => void (beats = []),
        // One round after `minutes`, with the computer's last heartbeat saying `reading`.
        round: async (reading: CiDisk | undefined, minutes = 5): Promise<void> => {
            clock.now += minutes * MIN;
            beats = [{ id: "omen", at: clock.now, disk: reading }];
            await watch.round();
        },
        told: () => notices.map((notice) => (notice.kind === "trouble" ? notice.trouble.kind : "over")),
    };
};

describe("troubleIn", () => {
    it("is nothing while the disk is kept and has room", () => {
        expect(troubleIn(disk({}, 10 * MIN))).toBeUndefined();
    });

    it("names what is wrong and for how long, by the computer's own clock", () => {
        expect(troubleIn(disk())).toEqual({ kind: "unkept", forMs: 0 });
        expect(troubleIn(disk({}, CI_DISK_STALE_MS + MIN))).toEqual({ kind: "stopped", forMs: CI_DISK_STALE_MS + MIN });
        expect(troubleIn(disk({ shortSince: iso(30) }, 5 * MIN))).toEqual({ kind: "short", forMs: 35 * MIN });
        expect(troubleIn(disk({ failingSince: iso(60) }, 0))).toEqual({ kind: "failing", forMs: HOUR });
        expect(troubleIn(disk({ held: true, shortSince: iso(45) }))).toEqual({ kind: "held", forMs: 45 * MIN });
    });

    it("does not trust what a stopped service last said", () => {
        expect(troubleIn(disk({ held: true, shortSince: iso(45) }, 13 * 24 * HOUR))?.kind).toBe("stopped");
    });
});

describe("the watch", () => {
    it("tells the owner nothing keeps a computer's CI disk after half an hour, with hundreds of gigabytes still free", async () => {
        const run = watching();
        await run.round(disk());
        await run.round(disk(), 25);
        expect(run.notices).toEqual([]);
        expect(run.watch.trouble("omen")).toBeUndefined();
        await run.round(disk());
        expect(run.told()).toEqual(["unkept"]);
        expect(run.watch.trouble("omen")).toMatchObject({ kind: "unkept", since: NOW + 5 * MIN, freeBytes: 271 * GB });
    });

    it("tells a stopped upkeep the round it goes stale, and says when it is kept again", async () => {
        const run = watching();
        await run.round(disk({}, CI_DISK_STALE_MS));
        expect(run.notices).toEqual([]);
        await run.round(disk({}, CI_DISK_STALE_MS + 5 * MIN));
        expect(run.told()).toEqual(["stopped"]);
        await run.round(disk({}));
        expect(run.told()).toEqual(["stopped", "over"]);
        expect(run.watch.trouble("omen")).toBeUndefined();
    });

    it("tells a drive the passes cannot get back over its line, with what they leave alone, then again when it stops the runners", async () => {
        const run = watching();
        await run.round(disk({ shortSince: iso(15) }));
        expect(run.notices).toEqual([]);
        await run.round(disk({ shortSince: iso(30) }));
        expect(run.notices).toMatchObject([{ kind: "trouble", id: "omen", trouble: { kind: "short" }, leftAlone: ["2 sandbox volumes"] }]);
        await run.round(disk({ shortSince: iso(35) }));
        await run.round(disk({ shortSince: iso(40), held: true }));
        expect(run.told()).toEqual(["short", "held"]);
        // Better, not over: the roster says so, the owner's phone does not.
        await run.round(disk({ shortSince: iso(45) }));
        expect(run.told()).toEqual(["short", "held"]);
        expect(run.watch.trouble("omen")?.kind).toBe("short");
    });

    it("says it again once a day while it stands", async () => {
        const run = watching();
        await run.round(disk({ failingSince: iso(61), problem: "docker does not answer" }));
        await run.round(disk({ failingSince: iso(66), problem: "docker does not answer" }), 23 * 60);
        expect(run.told()).toEqual(["failing"]);
        await run.round(disk({ failingSince: iso(66), problem: "docker does not answer" }), 60);
        expect(run.told()).toEqual(["failing", "failing"]);
        expect(run.notices.at(-1)).toMatchObject({ trouble: { problem: "docker does not answer" } });
    });

    it("keeps what was told across a restart", async () => {
        const first = watching();
        await first.round(disk({ held: true }));
        const kept = first.written.at(-1) ?? {};
        const second = watching(kept);
        await second.watch.restore();
        expect(second.watch.trouble("omen")?.kind).toBe("held");
        await second.round(disk({ held: true }));
        expect(second.notices).toEqual([]);
        await second.round(disk({}));
        expect(second.told()).toEqual(["over"]);
    });

    it("takes an agent that only just started for no news, and a computer that hosts no runners any more for the end of it", async () => {
        const run = watching();
        await run.round(disk({ held: true }));
        await run.round(undefined);
        await run.round(undefined);
        expect(run.told()).toEqual(["held"]);
        await run.round(undefined, 15);
        expect(run.told()).toEqual(["held", "over"]);
    });

    it("leaves a computer that is away as it was told, and forgets a revoked one without a word", async () => {
        const run = watching();
        await run.round(disk({ held: true }));
        run.away();
        run.clock.now += HOUR;
        await run.watch.round();
        expect(run.watch.trouble("omen")?.kind).toBe("held");
        run.revoke();
        await run.watch.round();
        expect(run.watch.trouble("omen")).toBeUndefined();
        expect(run.told()).toEqual(["held"]);
        expect(run.written.at(-1)).toEqual({});
    });

    it("writes and announces only what moved", async () => {
        const run = watching();
        await run.round(disk({}));
        await run.round(disk({}));
        expect(run.written).toEqual([]);
        expect(run.changes()).toBe(0);
    });
});

test("only a computer's own side is read, and a heartbeat from before the field says nothing", () => {
    const answers: Record<string, unknown> = { omen: { ok: true, ciDisk: disk() }, [hostConnectionKey("omen", "wsl:archlinux")]: { ok: true, ciDisk: disk() }, rog: { ok: true } };
    const beats = ciDiskBeats({ connected: () => [...Object.keys(answers), "silent"], state: (id) => (id in answers ? { pinged: { at: 1, answer: answers[id] } } : {}) });
    expect(beats.map((beat) => beat.id)).not.toContain("silent");
    expect(beats.find((beat) => beat.id === "omen")?.disk).toEqual(disk());
    expect(beats.find((beat) => beat.id === "rog")?.disk).toBeUndefined();
    expect(beats).toHaveLength(2);
});

test("the roster carries what the owner was told", () => {
    // SAFETY: the roster's decoration reads only the id.
    const roster = ciDiskOnRoster([{ id: "omen" }, { id: "rog" }] as never, { trouble: (id) => (id === "omen" ? { kind: "held", since: 1, drive: "C:", freeBytes: 1, totalBytes: 2 } : undefined) });
    expect(roster[0]?.ciDisk?.kind).toBe("held");
    expect(roster[1] !== undefined && "ciDisk" in roster[1]).toBe(false);
});
