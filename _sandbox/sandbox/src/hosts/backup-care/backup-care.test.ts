import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceBackups } from "@intentic/sandbox-contract/schemas/device-backups";
import { type BackupCareNotice, type BackupCareRecord, createBackupCare, ownBackupsIn, type OwnBackups } from "./backup-care.js";

/* What the owner is told of this sandbox's backups, and how often. */

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-31T12:00:00Z");
const good = { id: "aaaa1111", at: NOW };

const watching = (kept?: BackupCareRecord) => {
    const clock = { now: NOW };
    const notices: BackupCareNotice[] = [];
    const written: BackupCareRecord[] = [];
    let changes = 0;
    let own: OwnBackups | undefined;
    const care = createBackupCare({
        store: { read: async () => kept, write: async (record) => void written.push(record) },
        tell: async (notice) => void notices.push(notice),
        own: async () => own,
        changed: () => void (changes += 1),
        logger: { info: () => undefined, warn: () => undefined },
        now: () => clock.now,
    });
    return {
        care,
        clock,
        written,
        changes: () => changes,
        round: async (backups: DeviceBackups | undefined, after = HOUR, notOnGit?: string[]): Promise<void> => {
            clock.now += after;
            own = backups === undefined ? undefined : { id: "rog", backups, notOnGit };
            await care.round();
        },
        told: () => notices.map((notice) => (notice.kind === "trouble" ? notice.trouble.kind : "over")),
    };
};

const outside = (at: number) => ({ place: "/mnt/nas", at, repo: "/mnt/nas/r" });

test("the copy outside is told on its seventh day, once a week after, and its return is said", async () => {
    const run = watching();
    await run.round({ generations: [good], outside: outside(NOW) }, 6 * DAY);
    expect(run.told()).toEqual([]);
    await run.round({ generations: [good], outside: outside(NOW) }, DAY);
    await run.round({ generations: [good], outside: outside(NOW) });
    await run.round({ generations: [good], outside: outside(NOW) }, 5 * DAY);
    expect(run.told()).toEqual(["outsideOld"]);
    expect(run.care.trouble("rog")).toEqual({ kind: "outsideOld", since: NOW });
    expect(run.care.trouble("omen")).toBeUndefined();
    await run.round({ generations: [good], outside: outside(NOW) }, 2 * DAY);
    expect(run.told()).toEqual(["outsideOld", "outsideOld"]);
    await run.round({ generations: [good], outside: outside(run.clock.now) });
    expect(run.told()).toEqual(["outsideOld", "outsideOld", "over"]);
    expect(run.care.trouble("rog")).toBeUndefined();
});

test("a place nothing arrives in goes stale from when it was first seen, across a restart", async () => {
    const run = watching();
    const empty = { generations: [good], outside: { place: "/mnt/nas" } };
    await run.round(empty);
    const kept = run.written.at(-1);
    expect(kept).toEqual({ id: "rog", bareSince: NOW + HOUR });
    const later = watching(kept);
    await later.care.restore();
    await later.round(empty, 6 * DAY);
    expect(later.told()).toEqual([]);
    await later.round(empty, DAY + HOUR);
    expect(later.told()).toEqual(["outsideOld"]);
});

test("no place outside is shown and never sent", async () => {
    const run = watching();
    await run.round({ generations: [good] });
    await run.round({ generations: [good] }, 30 * DAY);
    expect(run.told()).toEqual([]);
    expect(run.care.trouble("rog")).toEqual({ kind: "outsideNone", since: NOW + HOUR });
});

test("a sandbox git has whole is neither offered a place nor told of a drive it once copied to", async () => {
    const run = watching();
    await run.round({ generations: [good] });
    expect(run.care.trouble("rog")?.kind).toBe("outsideNone");
    await run.round({ generations: [good] }, HOUR, []);
    expect(run.care.trouble("rog")).toBeUndefined();
    await run.round({ generations: [good], outside: { at: NOW, repo: "/media/usb/r" } }, 30 * DAY, []);
    expect([run.care.trouble("rog"), run.told()]).toEqual([undefined, []]);
    await run.round({ generations: [good] }, HOUR, ["my-app"]);
    expect(run.care.trouble("rog")?.kind).toBe("outsideNone");
});

test("something worse is told at once, something better is only shown, and a restart repeats neither", async () => {
    const run = watching();
    const failed = { at: NOW, result: "failed", said: "its conversation database does not open" };
    const damaged = { at: NOW, result: "damaged", said: "pack aa contains 2 errors" };
    await run.round({ generations: [good], outside: outside(NOW), test: failed });
    await run.round({ generations: [good], outside: outside(NOW), test: failed, check: damaged });
    await run.round({ generations: [good], outside: outside(NOW), test: failed });
    expect(run.told()).toEqual(["restoreFailed", "damaged"]);
    expect(run.care.trouble("rog")?.kind).toBe("restoreFailed");
    const again = watching(run.written.at(-1));
    await again.care.restore();
    await again.round({ generations: [good], outside: outside(NOW), test: failed });
    expect(again.told()).toEqual([]);
    expect(again.care.trouble("rog")?.kind).toBe("restoreFailed");
});

test("a computer that is away, and an ic that says nothing of its backups, leave what is known as it is", async () => {
    const run = watching();
    await run.round({ generations: [{ ...good, doubt: "no-workspace" }], outside: outside(NOW) });
    await run.round(undefined, 30 * DAY);
    expect(run.told()).toEqual(["doubted"]);
    expect(run.care.trouble("rog")?.kind).toBe("doubted");
});

test("what did not move is neither written nor announced", async () => {
    const run = watching();
    await run.round({ generations: [good], outside: outside(NOW) });
    await run.round({ generations: [good], outside: outside(NOW) });
    expect([run.written.length, run.changes()]).toEqual([1, 0]);
});

test("the row read is this sandbox's own, from the side of the computer that keeps it", () => {
    const box = (slug: string, over: Partial<DeviceSandbox> = {}): DeviceSandbox => ({ slug, container: slug, running: true, image: "x", ...over });
    const device = (hostId: string, sandboxes: DeviceSandbox[], over: Partial<Device> = {}): Device => ({ key: hostId, label: hostId, hostId, online: true, sandboxes, ...over });
    const backups = { generations: [good] };
    const rows = [
        device("rog", [box("mine", { keptElsewhere: "linux/arch" }), box("other", { backups })]),
        device("rog::wsl:arch", [box("mine", { backups, lastBackup: { at: 3, repo: "/r" } })]),
        device("omen", [box("mine", { backups })], { online: false }),
    ];
    expect(ownBackupsIn(rows, "mine")).toEqual({ id: "rog", backups, lastBackup: { at: 3, repo: "/r" }, daily: undefined });
    expect(ownBackupsIn(rows, "gone")).toBeUndefined();
    expect(ownBackupsIn(rows, undefined)).toBeUndefined();
});
