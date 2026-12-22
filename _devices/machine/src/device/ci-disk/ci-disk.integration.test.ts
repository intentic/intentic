import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CI_DISK_STALE_MS, type CiDisk, type CiDiskReport } from "@intentic/sandbox-contract/schemas/ci-disk";
import { createCiDiskWatch, keptByFleet, linuxPlaces, readCiDisk, windowsPlaces } from "./ci-disk.js";

/* What a computer that hosts CI runners says of their disk with every heartbeat. On omen nothing said anything for
   thirteen days: the service that would have cleaned was told not to, and nobody was signed in to notice. */

const NOW = Date.parse("2026-12-22T12:00:00Z");

const report = (over: Partial<CiDiskReport> = {}): CiDiskReport => ({
    version: "1.480.0",
    at: "2026-12-22T11:50:00Z",
    drive: "C:",
    freeBytes: 300,
    totalBytes: 1000,
    lineBytes: 150,
    holdBytes: 50,
    held: false,
    leftAlone: [],
    ...over,
});

const linux = () => {
    const root = mkdtempSync(join(tmpdir(), "ci-disk-"));
    const [home, state, config] = [join(root, "home"), join(root, "state"), join(root, "fleet.json")];
    mkdirSync(home);
    mkdirSync(state);
    return { home, state, config, places: linuxPlaces({ home, state, config }) };
};

describe("readCiDisk", () => {
    it("says nothing on a computer that hosts no runners", async () => {
        const host = linux();
        mkdirSync(join(host.home, "actions-runner-old"));
        expect(await readCiDisk(host.places, NOW)).toBeUndefined();
    });

    it("names a computer whose runners have no fleet service, by its own reading of the drive", async () => {
        const host = linux();
        mkdirSync(join(host.home, "actions-runner-worker-1"));
        writeFileSync(join(host.home, "actions-runner-worker-1", ".runner"), "{}");
        const read = await readCiDisk(host.places, NOW);
        expect(read).toMatchObject({ drive: "/" });
        expect(read?.totalBytes).toBeGreaterThan(0);
        expect(read?.report).toBeUndefined();
        expect(keptByFleet(read)).toBe(false);
    });

    it("carries the service's last report with its age by this computer's clock, and reads one it cannot parse as none", async () => {
        const host = linux();
        writeFileSync(host.config, "{}");
        writeFileSync(host.places.report, JSON.stringify(report()));
        const read = await readCiDisk(host.places, NOW);
        expect(read).toMatchObject({ report: { version: "1.480.0" }, reportAgeMs: 10 * 60_000 });
        expect(keptByFleet(read)).toBe(true);
        expect(keptByFleet(await readCiDisk(host.places, NOW + CI_DISK_STALE_MS))).toBe(false);
        writeFileSync(host.places.report, "{ half");
        expect((await readCiDisk(host.places, NOW))?.report).toBeUndefined();
    });
});

describe("windowsPlaces", () => {
    it("takes the fleet task's own script as the sign of runners, and the machine-wide folder as the report's", async () => {
        const local = mkdtempSync(join(tmpdir(), "ci-disk-local-"));
        const shared = mkdtempSync(join(tmpdir(), "ci-disk-data-"));
        const places = windowsPlaces({ LOCALAPPDATA: local, ProgramData: shared });
        expect(places?.report).toBe(join(shared, "intentic-ci", "disk-report.json"));
        expect(await places?.hostsRunners()).toBe(false);
        mkdirSync(join(local, "intentic", "ci-fleet"), { recursive: true });
        writeFileSync(join(local, "intentic", "ci-fleet", "reconcile.ps1"), "");
        expect(await places?.hostsRunners()).toBe(true);
        expect(windowsPlaces({})).toBeUndefined();
    });
});

describe("createCiDiskWatch", () => {
    const DISK: CiDisk = { drive: "C:", freeBytes: 1, totalBytes: 2 };

    it("never holds the caller, and reads again a minute on", async () => {
        const clock = { now: 0 };
        let reads = 0;
        const watch = createCiDiskWatch({ read: async () => ({ ...DISK, freeBytes: ++reads }), log: () => undefined, now: () => clock.now });
        expect(watch.current()).toBeUndefined();
        await Promise.resolve();
        await Promise.resolve();
        expect(watch.current()?.freeBytes).toBe(1);
        clock.now = 60_000;
        watch.current();
        await Promise.resolve();
        await Promise.resolve();
        expect(watch.current()?.freeBytes).toBe(2);
    });

    it("drops a reading it can no longer make, and says so once", async () => {
        const clock = { now: 0 };
        const said: string[] = [];
        const answers: (CiDisk | undefined)[] = [DISK, undefined, undefined];
        const watch = createCiDiskWatch({
            read: async () => {
                const next = answers.shift();
                if (next === undefined) {
                    throw new Error("EIO");
                }
                return next;
            },
            log: (line) => void said.push(line),
            now: () => clock.now,
        });
        for (const at of [0, 60_000, 120_000]) {
            clock.now = at;
            watch.current();
            // one microtask for the read, one for what it settles
            await new Promise((resolve) => setImmediate(resolve));
        }
        expect(watch.current()).toBeUndefined();
        expect(said).toHaveLength(1);
        expect(said[0]).toContain("EIO");
    });
});
