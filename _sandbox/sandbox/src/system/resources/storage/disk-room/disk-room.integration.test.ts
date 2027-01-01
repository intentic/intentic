import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_RESERVE_FILE, HOST_RESERVE_STALE_MS } from "@intentic/sandbox-contract/schemas/host-reserve";
import { opt } from "../../../../opt.js";
import { GIB } from "../checkout-space.js";
import { readHistorySpace } from "../checkout-admission.js";
import { diskFactsOf, type DiskRoom, driveKeptByHost, judgeDisk, lendDiskAs, MIN_JOB_BYTES, readDiskRoom, readHostReserve, runnerSlugOf } from "./disk-room.js";

// Whose disk this is decides the rule: a runner whose host keeps a reserve is judged by that room alone; any other disk
// keeps the floor and the Windows drive's critical line.

const NOW = Date.parse("2026-12-08T12:00:00Z");
const hostDir = (at: number, rejected: readonly string[] = [], slugs?: string[], driveFreeBytes = 120 * GIB): string => {
    const dir = mkdtempSync(join(tmpdir(), "host-reserve-"));
    writeFileSync(
        join(dir, HOST_RESERVE_FILE),
        JSON.stringify({
            v: 1,
            at,
            drive: "C:\\",
            driveTotalBytes: 1000 * GIB,
            driveFreeBytes,
            reserveBytes: 100 * GIB,
            roomBytes: slugs === undefined ? 30 * GIB : 5 * GIB,
            ...opt("allocation", slugs && { slugs, poolBytes: 10 * GIB }),
            rejected: rejected.map((slug) => ({ slug, since: at, reason: "omen's C: drive is under the 100 GB it keeps." })),
        }),
    );
    return dir;
};
const ownSpace = async () => ({ freeBytes: 400 * GIB, totalBytes: 1000 * GIB });

describe("the host's reserve as a runner reads it", () => {
    test("no file, or one the host stopped writing, is no promise of room", async () => {
        expect(await readHostReserve(NOW, mkdtempSync(join(tmpdir(), "no-reserve-")))).toBeUndefined();
        expect(await readHostReserve(NOW, hostDir(NOW - HOST_RESERVE_STALE_MS - 1))).toBeUndefined();
        expect((await readHostReserve(NOW, hostDir(NOW - 60_000)))?.roomBytes).toBe(30 * GIB);
    });

    test("a runner's slug is ic's name for its container, else runner-<id>", () => {
        expect(runnerSlugOf("omen", { HOST_SANDBOX_SLUG: "runner-omen-runner" })).toBe("runner-omen-runner");
        expect(runnerSlugOf("omen", {})).toBe("runner-omen");
    });
});

describe("the rule a disk is judged by", () => {
    test("only the runners in this host reading can spend their share of a shared drive", async () => {
        process.env["INTENTIC_HOST_DISK_DIR"] = hostDir(NOW, [], ["runner-a", "runner-b"]);
        for (const slug of ["runner-a", "runner-b", "runner-new"]) {
            const room = await readDiskRoom(ownSpace, NOW, slug);
            expect(judgeDisk(room, 0, 7 * GIB).allowed).toBe(false);
            expect(judgeDisk(room, 0, 5 * GIB).allowed).toBe(slug !== "runner-new");
        }
    });
    const previous = process.env["INTENTIC_HOST_DISK_DIR"];
    afterEach(() => {
        if (previous === undefined) {
            delete process.env["INTENTIC_HOST_DISK_DIR"];
        } else {
            process.env["INTENTIC_HOST_DISK_DIR"] = previous;
        }
    });

    test("a runner under a fresh reserve reads its host's room, rejected where the host names it", async () => {
        process.env["INTENTIC_HOST_DISK_DIR"] = hostDir(NOW, ["runner-omen"]);
        const room = await readDiskRoom(ownSpace, NOW + 1, "runner-omen");
        expect(room).toMatchObject({ kind: "reserve", roomBytes: 30 * GIB, at: NOW, rejection: { slug: "runner-omen" } });
        expect(await readDiskRoom(ownSpace, NOW + 2, "runner-omen-runner")).not.toHaveProperty("rejection");
    });

    test("a rejected runner reads the share it would have again once the drive is over the reserve, and none while it is under", async () => {
        process.env["INTENTIC_HOST_DISK_DIR"] = hostDir(NOW, ["runner-omen"], ["runner-omen-runner"]);
        expect(await readDiskRoom(ownSpace, NOW + 5, "runner-omen")).toMatchObject({ roomBytes: 0, recoveredBytes: 5 * GIB, rejection: { slug: "runner-omen" } });
        expect(await readDiskRoom(ownSpace, NOW + 5, "runner-omen-runner")).not.toHaveProperty("recoveredBytes");
        process.env["INTENTIC_HOST_DISK_DIR"] = hostDir(NOW, ["runner-omen"], ["runner-omen-runner"], 99 * GIB);
        expect(await readDiskRoom(ownSpace, NOW + 5, "runner-omen")).not.toHaveProperty("recoveredBytes");
    });

    test("the owner's own sandbox is judged by its own disk whatever its host writes, as is a runner whose host went quiet", async () => {
        process.env["INTENTIC_HOST_DISK_DIR"] = hostDir(NOW);
        expect((await readDiskRoom(ownSpace, NOW + 3, undefined)).kind).toBe("own");
        process.env["INTENTIC_HOST_DISK_DIR"] = hostDir(NOW - HOST_RESERVE_STALE_MS - 1);
        expect((await readDiskRoom(ownSpace, NOW + 4, "runner-omen")).kind).toBe("own");
    });
});

describe("the Windows drive under the engine, on a runner whose host keeps a reserve", () => {
    const saved = { engine: process.env["HOST_ENGINE"], dir: process.env["INTENTIC_HOST_DISK_DIR"] };
    afterEach(() => {
        lendDiskAs(undefined);
        for (const [name, value] of [
            ["HOST_ENGINE", saved.engine],
            ["INTENTIC_HOST_DISK_DIR", saved.dir],
        ] as const) {
            if (value === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = value;
            }
        }
    });
    // ic's hint beside the host's reserve: C: down to 18.5 GB, the engine's disk with 600 GiB of its 1 TB free.
    const hinted = (reserveAt: number): string => {
        const dir = hostDir(reserveAt);
        writeFileSync(
            join(dir, "disk-intentic.json"),
            JSON.stringify({ v: 1, at: Date.now(), engine: "intentic", drive: "C:\\", driveFreeBytes: 18_500_000_000, driveTotalBytes: 1000 * GIB, backingPath: "C:\\ext4.vhdx", backingBytes: 100 * GIB }),
        );
        process.env["HOST_ENGINE"] = "intentic";
        process.env["INTENTIC_HOST_DISK_DIR"] = dir;
        return dir;
    };
    const MIB = 1024 ** 2;
    const readVolume = async () => ({ type: 0xef53, bsize: MIB, frsize: MIB, blocks: 1024 * 1024, bfree: 600 * 1024, bavail: 600 * 1024, files: 100, ffree: 80 });

    test("is the host's to keep: the volume, and the disk-pressure watch that reads it, are judged by the volume alone", async () => {
        hinted(Date.now());
        lendDiskAs("runner-omen");
        expect(await driveKeptByHost()).toBe(true);
        expect(await readHistorySpace("runner-history", true, readVolume)).toEqual({ freeBytes: 600 * GIB, totalBytes: 1024 * GIB });
    });

    test("stays capped by the drive on the owner's own sandbox, and on a runner whose host stopped writing its reserve", async () => {
        hinted(Date.now());
        expect(await driveKeptByHost()).toBe(false);
        expect((await readHistorySpace("runner-history", true, readVolume)).limitedBy).toEqual({ drive: "C:\\", driveFreeBytes: 18_500_000_000 });
        hinted(Date.now() - HOST_RESERVE_STALE_MS - 60_000);
        lendDiskAs("runner-omen");
        expect(await driveKeptByHost()).toBe(false);
        expect((await readHistorySpace("runner-history", true, readVolume)).limitedBy?.drive).toBe("C:\\");
    });
});

describe("a verdict and what a machine tells its parent", () => {
    const reserve = (roomBytes: number, rejected = false): DiskRoom => ({
        kind: "reserve",
        roomBytes,
        reserveBytes: 100 * GIB,
        drive: "C:\\",
        at: NOW,
        ...opt("rejection", rejected ? { slug: "runner-omen", since: NOW, reason: "omen wants its disk back." } : undefined),
    });

    test("under a reserve, room less what is promised and nothing else: no floor, no share of the drive", () => {
        expect(judgeDisk(reserve(30 * GIB), 10 * GIB, 20 * GIB)).toEqual({ allowed: true });
        expect(judgeDisk(reserve(30 * GIB), 10 * GIB, 21 * GIB)).toMatchObject({ allowed: false, code: "no-room", leftBytes: 20 * GIB });
        expect(judgeDisk(reserve(500 * GIB, true), 0, 1)).toEqual({ allowed: false, code: "host-rejected", reason: "omen wants its disk back." });
    });

    test("on its own disk, the floor a checkout keeps and the Windows drive's critical line", () => {
        expect(judgeDisk({ kind: "own", space: { freeBytes: 30 * GIB, totalBytes: 1000 * GIB }, at: NOW }, 0, 10 * GIB)).toEqual({ allowed: true });
        expect(judgeDisk({ kind: "own", space: { freeBytes: 30 * GIB, totalBytes: 1000 * GIB }, at: NOW }, 5 * GIB, 10 * GIB)).toMatchObject({ allowed: false, code: "no-room" });
        const critical = { freeBytes: 40 * GIB, totalBytes: 1000 * GIB, limitedBy: { drive: "C:\\", driveFreeBytes: 40 * GIB } };
        expect(judgeDisk({ kind: "own", space: critical, at: NOW }, 0, GIB)).toMatchObject({ allowed: false, reason: expect.stringContaining("under a twentieth") });
    });

    test("a runner reports its room less its promises, and refuses disk work while rejected or short of one job", () => {
        expect(diskFactsOf(reserve(30 * GIB), 10 * GIB)).toEqual({ freeBytes: 20 * GIB });
        expect(diskFactsOf(reserve(30 * GIB), 30 * GIB - MIN_JOB_BYTES + 1)).toMatchObject({ refusal: { code: "no-room" } });
        expect(diskFactsOf(reserve(500 * GIB, true), 0)).toEqual({ freeBytes: 500 * GIB, refusal: { code: "host-rejected", reason: "omen wants its disk back." } });
        expect(diskFactsOf({ kind: "own", space: { freeBytes: 4 * GIB, totalBytes: 100 * GIB }, at: NOW }, 0)).toMatchObject({ freeBytes: 4 * GIB, refusal: { code: "no-room" } });
    });
});
