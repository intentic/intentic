import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "pino";
import { startBootProfile } from "./boot-profile.js";

// Only what the profile reports: a warn naming the kept file.
const recorder = (): { readonly logger: Logger; readonly warned: Record<string, unknown>[] } => {
    const warned: Record<string, unknown>[] = [];
    const logger = { warn: (fields: Record<string, unknown>) => warned.push(fields) } as unknown as Logger;
    return { logger, warned };
};

const until = async (done: () => boolean, ms = 5_000): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!done()) {
        if (Date.now() > deadline) {
            throw new Error("timed out");
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
};

// When the record of the last start was written; 0 before any.
const recordAt = (dir: string): number => {
    const path = join(dir, "boot-profile.json");
    return existsSync(path) ? statSync(path).mtimeMs : 0;
};

// Named so the profile can be searched for it: the function a stall is blamed on.
const stallTheLoop = (ms: number): void => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        // Burning the loop on purpose.
    }
};

describe(`the boot profile`, () => {
    it(`keeps a stall's profile, with the function that held the loop in it`, async () => {
        const dir = mkdtempSync(join(tmpdir(), "boot-profile-"));
        const { logger, warned } = recorder();
        // The window counts from the first sample, so a profiler slow to start on a loaded runner cannot spend it.
        const boot = startBootProfile(logger, dir, { build: "1", windowMs: 2_000, stallMs: 150 });
        // Sampling starts over three inspector round-trips; a stall before them is measured but never profiled.
        await boot.ready;
        // And one tick of the delay monitor (20 ms resolution), which measures a stall only once its timer runs.
        await new Promise((resolve) => setTimeout(resolve, 50));
        stallTheLoop(300);
        await until(() => warned.length > 0);
        const file = readdirSync(dir).find((name) => name.endsWith(".cpuprofile"));
        expect(file).toMatch(/^boot-.*\.cpuprofile$/);
        expect(warned[0]).toMatchObject({ file: join(dir, file!) });
        const profile = JSON.parse(readFileSync(join(dir, file!), "utf8")) as { nodes: { callFrame: { functionName: string } }[] };
        expect(profile.nodes.some((node) => node.callFrame.functionName === "stallTheLoop")).toBe(true);
    });

    it(`keeps nothing from a boot the loop never stalled in`, async () => {
        const dir = mkdtempSync(join(tmpdir(), "boot-profile-"));
        const { logger } = recorder();
        startBootProfile(logger, dir, { build: "1", windowMs: 200, stallMs: 5_000 });
        await until(() => existsSync(join(dir, "boot-profile.json")));
        expect(readdirSync(dir)).toEqual(["boot-profile.json"]);
    });

    // A wake is a start somebody waits for, and starting the profiler holds the loop for as long as the daemon is big.
    it(`samples a build's first start and the one after a stall, and only times the others`, async () => {
        const dir = mkdtempSync(join(tmpdir(), "boot-profile-"));
        const record = (): unknown => JSON.parse(readFileSync(join(dir, "boot-profile.json"), "utf8"));
        const profiles = (): number => readdirSync(dir).filter((name) => name.endsWith(".cpuprofile")).length;
        const passed = async (build: string, stallMs: number): Promise<Record<string, unknown> | undefined> => {
            const before = recordAt(dir);
            const { logger, warned } = recorder();
            const boot = startBootProfile(logger, dir, { build, windowMs: 200, stallMs: 100 });
            await boot.ready;
            await new Promise((resolve) => setTimeout(resolve, 50));
            stallTheLoop(stallMs);
            await until(() => recordAt(dir) !== before && (stallMs === 0 || warned.length > 0));
            return warned[0];
        };

        await passed("1", 0);
        expect(record()).toEqual({ build: "1", stalled: false });
        // Settled: a stall is timed and logged, with no profile of it.
        expect(await passed("1", 250)).not.toHaveProperty("file");
        expect([record(), profiles()]).toEqual([{ build: "1", stalled: true }, 0]);
        // The start after a stall is sampled.
        expect(await passed("1", 250)).toHaveProperty("file");
        expect(profiles()).toBe(1);
        // And an update's first start is, however well the last build did.
        await passed("1", 0);
        expect(await passed("2", 250)).toHaveProperty("file");
        expect(profiles()).toBe(2);
    });

    it(`leaves what the last start said to a start stopped inside its window`, async () => {
        const dir = mkdtempSync(join(tmpdir(), "boot-profile-"));
        const { logger } = recorder();
        const boot = startBootProfile(logger, dir, { build: "1", windowMs: 200, stallMs: 5_000 });
        await boot.ready;
        boot.stop();
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(readdirSync(dir)).toEqual([]);
    });

    it(`holds the newest three and removes older ones`, async () => {
        const dir = mkdtempSync(join(tmpdir(), "boot-profile-"));
        for (const day of ["01", "02", "03"]) {
            writeFileSync(join(dir, `boot-2026-01-${day}T00-00-00.000Z.cpuprofile`), "{}");
        }
        writeFileSync(join(dir, "daemon.log"), "");
        const { logger, warned } = recorder();
        startBootProfile(logger, dir, { build: "1", windowMs: 300, stallMs: 50 });
        await new Promise((resolve) => setTimeout(resolve, 30));
        stallTheLoop(120);
        await until(() => warned.length > 0);
        const kept = readdirSync(dir).toSorted();
        expect(kept).toHaveLength(5);
        expect(kept).toContain("daemon.log");
        expect(kept).not.toContain("boot-2026-01-01T00-00-00.000Z.cpuprofile");
    });
});
