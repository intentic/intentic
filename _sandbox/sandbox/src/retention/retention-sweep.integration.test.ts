import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RetentionSettingsSchema, type RetentionSettings } from "@intentic/sandbox-contract/schemas/data-protection";
import { unstubbed } from "@intentic/testing";
import { createLogger } from "../logger.js";
import { statePath } from "../state-paths.js";
import { removeAgedFiles } from "./aged-files.js";
import { removeAgedCaptures, type RetentionDeps, type RetentionPass, runRetentionSweep } from "./retention-sweep.js";

// Zero disables a kind; each positive setting must reach exactly its
// own kind with the right cut.

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-10-13T12:00:00Z");

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "intentic-retention-sweep-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

const KEEPING_ALL: RetentionSettings = {
    transcriptDays: 0,
    restorePointKeepDays: 0,
    privacyVaultDays: 0,
    cacheKeepDays: 0,
    rawOutputKeepDays: 0,
    activityKeepDays: 0,
    screenshotKeepDays: 0,
    recordingKeepDays: 0,
    cameraFrameKeepDays: 0,
};

// Every store a sweep could touch throws if reached; a test provides the ones its settings name.
const depsWith = (retention: Partial<RetentionSettings>, provided: Partial<RetentionDeps> = {}): RetentionDeps => ({
    settings: async () => ({ ...KEEPING_ALL, ...retention }),
    now: () => NOW,
    logger,
    transcripts: unstubbed<{ run: RetentionDeps["transcripts"] }>("transcripts", {}).run,
    history: unstubbed<RetentionDeps["history"]>("history", {}),
    vault: unstubbed<RetentionDeps["vault"]>("vault", {}),
    images: unstubbed<RetentionDeps["images"]>("images", {}),
    cacheDirs: unstubbed<{ dirs: RetentionDeps["cacheDirs"] }>("cacheDirs", {}).dirs,
    rawOutputDirs: unstubbed<{ dirs: RetentionDeps["rawOutputDirs"] }>("rawOutputDirs", {}).dirs,
    listening: unstubbed<{ run: RetentionDeps["listening"] }>("listening", {}).run,
    cameraFrames: unstubbed<{ run: RetentionDeps["cameraFrames"] }>("cameraFrames", {}).run,
    browserRecordings: unstubbed<{ run: RetentionDeps["browserRecordings"] }>("browserRecordings", {}).run,
    screenshots: unstubbed<{ run: RetentionDeps["screenshots"] }>("screenshots", {}).run,
    activity: unstubbed<{ run: RetentionDeps["activity"] }>("activity", {}).run,
    ...provided,
});

const aged = async (path: string, ageMs: number): Promise<void> => {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, "x");
    const at = new Date(NOW - ageMs);
    await utimes(path, at, at);
};

test("with every setting at zero the sweep touches nothing", async () => {
    const recorded: RetentionPass[] = [];
    expect(await runRetentionSweep({ ...depsWith({}), record: (pass) => recorded.push(pass) })).toEqual([]);
    expect(recorded).toEqual([]);
});

test("each positive setting reaches its own store with its own cut, and each pass is recorded", async () => {
    const calls: string[] = [];
    const recorded: RetentionPass[] = [];
    const passes = await runRetentionSweep({
        ...depsWith(
            { transcriptDays: 30, restorePointKeepDays: 7, privacyVaultDays: 90 },
            {
                transcripts: async (now, maxAgeMs) => {
                    calls.push(`transcripts ${String(maxAgeMs / DAY)} at ${String(now === NOW)}`);
                    return { deleted: ["a", "b"], failed: 0 };
                },
                history: {
                    prune: async (before) => {
                        calls.push(`restore points ${String((NOW - before) / DAY)}`);
                        return 5;
                    },
                },
                vault: {
                    expire: async (before) => {
                        calls.push(`vault ${String((NOW - before.getTime()) / DAY)}`);
                        return 3;
                    },
                },
                images: { expire: async () => 1 },
                listening: async (what, before) => {
                    calls.push(`listening ${what} ${String((NOW - before) / DAY)}`);
                    return ["listen-a"];
                },
            },
        ),
        record: (pass) => recorded.push(pass),
    });
    expect(calls).toEqual(["transcripts 30 at true", "restore points 7", "vault 90", "listening transcripts 30"]);
    expect(passes.map(({ kind, days, deleted }) => [kind, days, deleted])).toEqual([
        ["transcripts", 30, 2],
        ["restorePoints", 7, 5],
        ["privacyVault", 90, 4],
        ["listening", 30, 1],
    ]);
    expect(passes[0]?.ids).toEqual(["a", "b"]);
    expect(recorded).toEqual(passes);
});

test("a kind not asked for is not run, and one that fails leaves the rest running", async () => {
    const passes = await runRetentionSweep(
        depsWith(
            { transcriptDays: 30, restorePointKeepDays: 7, privacyVaultDays: 90 },
            {
                transcripts: async () => {
                    throw new Error("the database is locked");
                },
                vault: { expire: async () => 2 },
                images: { expire: async () => 0 },
            },
        ),
        ["transcripts", "privacyVault"],
    );
    expect(passes.map(({ kind, deleted }) => [kind, deleted])).toEqual([["privacyVault", 2]]);
});

test("caches and raw output lose the files written before the cut, at any depth, and keep the rest", async () => {
    const cache = join(dir, "cache");
    const logs = join(dir, "raw-output");
    await aged(join(cache, "derived", "docs", "old.pdf.md"), 40 * DAY);
    await aged(join(cache, "derived", "new.docx.md"), DAY);
    await aged(join(logs, "agent-1.log"), 40 * DAY);
    await aged(join(logs, "agent-2.log"), 10 * DAY);
    const passes = await runRetentionSweep(
        depsWith({ cacheKeepDays: 30, rawOutputKeepDays: 5 }, { cacheDirs: async () => [cache, join(dir, "absent")], rawOutputDirs: async () => [logs] }),
    );
    expect(passes.map(({ kind, deleted }) => [kind, deleted])).toEqual([
        ["caches", 1],
        ["rawOutput", 2],
    ]);
    expect(existsSync(join(cache, "derived", "docs"))).toBe(false);
    expect(existsSync(join(cache, "derived", "new.docx.md"))).toBe(true);
    // The folder itself stays for its writers.
    expect(existsSync(logs)).toBe(true);
});

test("recordings, camera frames and the activity record each go by their own setting's days", async () => {
    const asked: [string, number][] = [];
    const ask = (what: string, before: number): void => void asked.push([what, (NOW - before) / DAY]);
    const passes = await runRetentionSweep(
        depsWith(
            { recordingKeepDays: 7, cameraFrameKeepDays: 5, activityKeepDays: 90 },
            {
                listening: async (what, before) => {
                    ask(`listening ${what}`, before);
                    return ["listen-a", "listen-b"];
                },
                browserRecordings: async (before) => {
                    ask("browser recordings", before);
                    return ["web-2026-10-01T08-00-00.mp4"];
                },
                cameraFrames: async (before) => {
                    ask("camera frames", before);
                    return ["watch-a"];
                },
                activity: async (before) => {
                    ask("activity", before);
                    return 12;
                },
            },
        ),
    );
    expect(asked).toEqual([
        ["listening recordings", 7],
        ["browser recordings", 7],
        ["camera frames", 5],
        ["activity", 90],
    ]);
    expect(passes).toEqual([
        { kind: "recordings", days: 7, before: NOW - 7 * DAY, deleted: 3, ids: ["listen-a", "listen-b", "web-2026-10-01T08-00-00.mp4"] },
        { kind: "cameraFrames", days: 5, before: NOW - 5 * DAY, deleted: 1, ids: ["watch-a"] },
        { kind: "activity", days: 90, before: NOW - 90 * DAY, deleted: 12 },
    ]);
});

test("browser captures past the cut go, save those a message names, the recordings below and everything else in artifacts", async () => {
    const captures = statePath(dir, ".intentic/records/artifacts/", "browser");
    const recording = join(captures, "conv-a", "web-2026-08-01T08-00-00.mp4");
    const attachment = statePath(dir, ".intentic/records/artifacts/", "attachments", "report.pdf");
    for (const path of [join(captures, "old.png"), join(captures, "named.png"), recording, attachment]) {
        await aged(path, 40 * DAY);
    }
    await aged(join(captures, "fresh.png"), DAY);

    expect(await removeAgedCaptures(dir, NOW - 30 * DAY, async () => new Set([".intentic/records/artifacts/browser/named.png"]))).toBe(1);

    expect((await readdir(captures)).toSorted()).toEqual(["conv-a", "fresh.png", "named.png"]);
    expect([existsSync(recording), existsSync(attachment)]).toEqual([true, true]);
});

test("the captures' sweep reads no conversation's record while nothing is old enough to go", async () => {
    await aged(statePath(dir, ".intentic/records/artifacts/", "browser", "fresh.png"), DAY);
    const named = jest.fn(async () => new Set<string>());
    expect(await removeAgedCaptures(dir, NOW - 30 * DAY, named)).toBe(0);
    expect(named).not.toHaveBeenCalled();
});

test("removeAgedFiles on a folder that does not exist removes nothing", async () => {
    expect(await removeAgedFiles(join(dir, "nowhere"), NOW)).toBe(0);
});

test("the setting's own defaults reach every kind but transcripts, the shield and listening", async () => {
    const deps = depsWith(
        {},
        {
            history: { prune: async () => 0 },
            cacheDirs: async () => [],
            rawOutputDirs: async () => [],
            listening: async () => [],
            browserRecordings: async () => [],
            cameraFrames: async () => [],
            screenshots: async () => 0,
            activity: async () => 0,
        },
    );
    const passes = await runRetentionSweep({ ...deps, settings: async () => RetentionSettingsSchema.parse({}) });
    expect(passes.map(({ kind, days }) => [kind, days])).toEqual([
        ["restorePoints", 30],
        ["caches", 30],
        ["rawOutput", 14],
        ["recordings", 7],
        ["cameraFrames", 7],
        ["screenshots", 30],
        ["activity", 90],
    ]);
});
