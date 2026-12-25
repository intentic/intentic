import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { LowDiskReading, Pairing } from "../config.js";
import {
    diskFloor,
    FLOOR_MAX_BYTES,
    FLOOR_MIN_BYTES,
    guardDisks,
    lowDiskStep,
    readDisk,
    RESUME_MARGIN_BYTES,
    writesToDisk,
} from "../low-disk.js";
import { runWatched } from "../exec.js";

// The two limits the watcher keeps on what it may spend on this computer: a command that may run as long as it keeps
// moving (exec.ts `runWatched`, which the git bridge's fetch runs under), and the floor kept free on the drive a synced
// folder is on (low-disk.ts).

describe("runWatched", () => {
    // The allowances are far apart, so which one ended the command is told by the ending and never by how fast this
    // machine starts a process.
    it.each<[string, string, Partial<Parameters<typeof runWatched>[2]>, string]>([
        ["ends by itself", "console.log('done')", {}, "exited"],
        ["goes quiet past its allowance", "setTimeout(() => {}, 60000)", { quietMs: 300 }, "stalled"],
        // The marker comes split across two writes, and the allowance it brings is the one that runs out.
        [
            "goes quiet past the allowance of the stretch it said it reached",
            "process.stderr.write('Resolving del'); setTimeout(() => process.stderr.write('tas: 100%\\n'), 20); setTimeout(() => {}, 60000)",
            { quietAfter: { said: /Resolving deltas: 100%/, quietMs: 300 } },
            "stalled",
        ],
        ["keeps talking up to its ceiling", "setInterval(() => console.log('.'), 50)", { ceilingMs: 300 }, "ceiling"],
        ["is stopped by the caller", "setInterval(() => console.log('.'), 50)", { signal: AbortSignal.timeout(300) }, "stopped"],
    ])("a command that %s", async (_what, source, limits, ending) => {
        const result = await runWatched(process.execPath, ["-e", source], { quietMs: 30_000, ceilingMs: 15_000, ...limits });
        expect<string>(result.ending).toBe(ending);
        expect(result.stdout.trim() === "done").toBe(ending === "exited");
    });
});

const GIB = 1024 ** 3;

describe("diskFloor", () => {
    it("is 2% of the drive, never under 5 GiB and never over 20 GiB", () => {
        expect(diskFloor(100 * GIB)).toBe(FLOOR_MIN_BYTES);
        expect(diskFloor(500 * GIB)).toBe(10 * GIB);
        expect(diskFloor(953 * GIB)).toBeCloseTo(19.06 * GIB, -6);
        expect(diskFloor(4096 * GIB)).toBe(FLOOR_MAX_BYTES);
    });
});

describe("lowDiskStep", () => {
    const total = 500 * GIB; // floor 10 GiB
    it("pauses a pairing under the floor and leaves one above it alone", () => {
        expect(lowDiskStep({ freeBytes: 9 * GIB, totalBytes: total }, false)).toBe("pause");
        expect(lowDiskStep({ freeBytes: 11 * GIB, totalBytes: total }, false)).toBe("none");
    });

    it("resumes only once the floor and its margin are free, so freeing a little does not start it all again", () => {
        expect(lowDiskStep({ freeBytes: 11 * GIB, totalBytes: total }, true)).toBe("hold");
        expect(lowDiskStep({ freeBytes: 10 * GIB + RESUME_MARGIN_BYTES, totalBytes: total }, true)).toBe("resume");
    });

    it("never pauses or lifts on a drive it could not measure", () => {
        expect(lowDiskStep(undefined, false)).toBe("none");
        expect(lowDiskStep(undefined, true)).toBe("hold");
    });
});

describe("writesToDisk", () => {
    const base: Pairing = { sandboxUrl: "https://s.example.dev", sandboxId: "s", mode: "sync", localDir: "/home/me/intentic/s" };
    it("guards a workspace folder and a two-way project, never a copy-first project or a mirror", () => {
        expect(writesToDisk(base)).toBe(true);
        expect(writesToDisk({ ...base, project: true, remoteDir: "/work/app", direction: "both" })).toBe(true);
        expect(writesToDisk({ ...base, project: true, remoteDir: "/work/app" })).toBe(false);
        expect(writesToDisk({ ...base, mode: "mirror" })).toBe(false);
    });
});

describe("guardDisks", () => {
    const total = 500 * GIB; // floor 10 GiB
    const base: Pairing = { sandboxUrl: "https://s.example.dev", sandboxId: "s", mode: "sync", localDir: "/home/me/intentic/s" };
    // A drive that reads `free`, and the record of what each pass wrote about it.
    const passOver = async (pairing: Pairing, free: number) => {
        const records: (LowDiskReading | undefined)[] = [];
        const held = await guardDisks(
            [pairing],
            () => undefined,
            async () => await Promise.resolve({ freeBytes: free, totalBytes: total }),
            async (_key, reading) => {
                records.push(reading);
                await Promise.resolve();
            },
        );
        return { held: [...held], records };
    };

    // Only the fact: which sessions stop and start is holds.ts's, so the lifting can no longer resume one somebody else
    // paused, or forget one it held.
    it("holds a pairing under its floor, keeps it held while short, and lets it go once floor and margin are free", async () => {
        const low = await passOver(base, 9 * GIB);
        expect(low.held).toEqual(["s"]);
        expect(low.records).toEqual([{ since: expect.any(Number), freeBytes: 9 * GIB, totalBytes: total }]);
        const short = { ...base, lowDisk: low.records[0] };
        expect(await passOver(short, 11 * GIB)).toEqual({ held: ["s"], records: [] });
        expect(await passOver(short, 10 * GIB + RESUME_MARGIN_BYTES)).toEqual({ held: [], records: [undefined] });
    });

    it("writes nothing for a drive with room that held nothing", async () => {
        expect(await passOver(base, 20 * GIB)).toEqual({ held: [], records: [] });
    });
});

describe("readDisk", () => {
    it("measures a folder not made yet on the drive of its nearest parent that exists", async () => {
        const dir = await mkdtemp(join(tmpdir(), "low-disk-"));
        try {
            const reading = await readDisk(join(dir, "not", "made", "yet"));
            expect(reading?.totalBytes).toBeGreaterThan(0);
            expect(reading?.freeBytes).toBeGreaterThanOrEqual(0);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
