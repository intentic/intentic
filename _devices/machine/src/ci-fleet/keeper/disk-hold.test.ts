import type { CiRunner } from "@intentic/sandbox-contract/schemas/ci-fleet";
import { reserveBytesFor } from "@intentic/sandbox-contract/schemas/host-reserve";
import { KeeperDiskConfigSchema } from "./keeper-config.js";
import { diskBounds, diskStep, driveName, insideWsl, watchedDrive } from "./disk-hold.js";
import { keeperVerdict } from "./fleet-keeper.js";

/* The host drive's floor, pure: where it sits on a drive, when the hold begins and when it lifts, which drive is read,
   and what the keeper decides for a runner while it stands. */

const GIB = 1024 ** 3;
const config = KeeperDiskConfigSchema.parse({});
// omen's C:, as df reads it.
const C_TOTAL = 952.7 * GIB;
const on = (freeGb: number, totalBytes = C_TOTAL) => ({ freeBytes: freeGb * GIB, totalBytes });
const T0 = Date.parse("2026-12-05T12:00:00Z");

test("the floor is 5% of the drive, never under 25 GB, and the hold lifts at twice it, within what a small drive has", () => {
    const c = diskBounds(C_TOTAL, config);
    expect([c.floor / GIB, c.release / GIB].map((gb) => gb.toFixed(1))).toEqual(["47.6", "95.3"]);
    expect(diskBounds(100 * GIB, config)).toEqual({ floor: 25 * GIB, release: 50 * GIB });
    // a 40 GB drive: the floor is half of it, and the release halfway between that and full
    expect(diskBounds(40 * GIB, config)).toEqual({ floor: 20 * GIB, release: 30 * GIB });
});

test("the floor is half the host's default reserve and the hold lifts at the reserve itself, so runners are rejected first", () => {
    for (const total of [C_TOTAL, 100 * GIB, 2000 * GIB]) {
        const reserve = reserveBytesFor(total, undefined);
        const { floor, release } = diskBounds(total, config);
        expect(Math.abs(floor - reserve / 2)).toBeLessThan(1);
        expect(Math.abs(release - reserve)).toBeLessThan(1);
    }
});

test("the hold begins under the floor, stands until twice the floor is free, and an unread drive changes nothing", () => {
    expect(diskStep(on(50), false, config)).toBe("clear");
    expect(diskStep(on(47), false, config)).toBe("hold");
    expect(diskStep(on(60), true, config)).toBe("held");
    expect(diskStep(on(95), true, config)).toBe("held");
    expect(diskStep(on(96), true, config)).toBe("release");
    expect(diskStep(undefined, true, config)).toBe("held");
    expect(diskStep(undefined, false, config)).toBe("clear");
    expect(diskStep(on(0, 0), true, config)).toBe("held");
    const off = KeeperDiskConfigSchema.parse({ enabled: false });
    expect(diskStep(on(1), true, off)).toBe("release");
    expect(diskStep(on(1), false, off)).toBe("clear");
});

test("inside WSL the Windows drive C: is read, on a native host /, and the settings name another", async () => {
    expect(insideWsl(["WSLInterop", "status"], undefined)).toBe(true);
    expect(insideWsl(["WSLInterop-late"], "")).toBe(true);
    expect(insideWsl(undefined, "archlinux")).toBe(true);
    expect(insideWsl(["status", "register"], undefined)).toBe(false);
    const binfmt = (names: string[] | undefined) => ({ list: async () => await Promise.resolve(names) });
    expect(await watchedDrive(config, binfmt(["WSLInterop"]), undefined)).toBe("/mnt/c");
    expect(await watchedDrive(config, binfmt(undefined), undefined)).toBe("/");
    expect(await watchedDrive(KeeperDiskConfigSchema.parse({ path: "/srv/runners" }), binfmt(["WSLInterop"]), undefined)).toBe("/srv/runners");
    expect([driveName("/mnt/c"), driveName("/mnt/d/"), driveName("/"), driveName("/mnt/c/Users")]).toEqual(["C:", "D:", "/", "/mnt/c/Users"]);
});

test("while the hold stands an idle runner that is up is stopped, a busy or down one is left, and nothing is started", () => {
    const runner = (over: Partial<CiRunner>): CiRunner => ({ name: "w1", unit: "actions.runner.x.w1.service", dir: "/r/1", user: "runner", light: false, state: "active", busy: false, draining: false, ...over });
    expect(keeperVerdict(runner({}), undefined, T0, "C:")).toEqual({ kind: "stop", drive: "C:" });
    expect(keeperVerdict(runner({ busy: true }), undefined, T0, "C:")).toMatchObject({ kind: "disk", busy: true, why: expect.stringMatching(/running a job; it is stopped when the job ends, while C: is low on free space/u) });
    expect(keeperVerdict(runner({ state: "failed" }), undefined, T0, "C:")).toEqual({ kind: "disk", busy: false, why: "w1 is left stopped while C: is low on free space" });
    // a hold of somebody else's still says its own why
    expect(keeperVerdict(runner({ state: "inactive", held: "board" }), undefined, T0, "C:").kind).toBe("leave");
    expect(keeperVerdict(runner({}), undefined, T0)).toEqual({ kind: "up" });
});
