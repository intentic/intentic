import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RetentionSettings } from "@intentic/sandbox-contract/schemas/data-protection";
import { unstubbed } from "@intentic/testing";
import { createLogger } from "../logger.js";
import { statePath } from "../state-paths.js";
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

// Each store's answer; one the settings do not name stays unstubbed, so reaching it throws, which the sweep warns of.
test.each<[string, Partial<RetentionSettings>, (cut: <T>(what: string, before: number, answer: T) => T) => Partial<RetentionDeps>, string[], Partial<RetentionPass>[]]>([
    ["nothing at zero", {}, () => ({}), [], []],
    [
        "transcripts, restore points and the vault",
        { transcriptDays: 30, restorePointKeepDays: 7, privacyVaultDays: 90 },
        (cut) => ({
            transcripts: async (now, maxAgeMs) => cut("transcripts", now - maxAgeMs, { deleted: ["a", "b"], failed: 1 }),
            history: { prune: async (before) => cut("restore points", before, 5) },
            vault: { expire: async (before) => cut("vault", before.getTime(), 3) },
            images: { expire: async (before) => cut("masked pictures", before.getTime(), 1) },
            listening: async (what, before) => cut(`listening ${what}`, before, ["listen-a"]),
        }),
        ["transcripts 30", "restore points 7", "vault 90", "masked pictures 90", "listening transcripts 30"],
        [
            { kind: "transcripts", days: 30, deleted: 2, ids: ["a", "b"], failed: 1 },
            { kind: "restorePoints", days: 7, deleted: 5 },
            { kind: "privacyVault", days: 90, deleted: 4 },
            { kind: "listening", days: 30, deleted: 1, ids: ["listen-a"] },
        ],
    ],
    [
        "recordings, camera frames, screenshots and the activity record",
        { recordingKeepDays: 7, cameraFrameKeepDays: 5, screenshotKeepDays: 21, activityKeepDays: 90 },
        (cut) => ({
            listening: async (what, before) => cut(`listening ${what}`, before, ["listen-a", "listen-b"]),
            browserRecordings: async (before) => cut("browser recordings", before, ["web.mp4"]),
            cameraFrames: async (before) => cut("camera frames", before, ["watch-a"]),
            screenshots: async (before) => cut("screenshots", before, 6),
            activity: async (before) => cut("activity", before, 12),
        }),
        ["listening recordings 7", "browser recordings 7", "camera frames 5", "screenshots 21", "activity 90"],
        [
            { kind: "recordings", days: 7, deleted: 3, ids: ["listen-a", "listen-b", "web.mp4"] },
            { kind: "cameraFrames", days: 5, deleted: 1, ids: ["watch-a"] },
            { kind: "screenshots", days: 21, deleted: 6 },
            { kind: "activity", days: 90, deleted: 12 },
        ],
    ],
])("each positive setting reaches its own stores with its own cut, and each pass is recorded: %s", async (_what, settings, stores, cuts, expected) => {
    const asked: string[] = [];
    const recorded: RetentionPass[] = [];
    const failures: unknown[] = [];
    const cut = <T>(what: string, before: number, answer: T): T => {
        asked.push(`${what} ${String((NOW - before) / DAY)}`);
        return answer;
    };
    const deps = depsWith(settings, stores(cut));
    const passes = await runRetentionSweep({ ...deps, logger: { info: () => undefined, warn: (said: unknown) => void failures.push(said) }, record: (pass) => recorded.push(pass) });
    expect(failures).toEqual([]);
    expect(asked).toEqual(cuts);
    expect(passes).toEqual(expected.map((pass) => expect.objectContaining(pass)));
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

test("browser captures past the cut go, save those a message names, the recordings below and everything else in artifacts", async () => {
    const captures = statePath(dir, ".intentic/records/artifacts/", "browser");
    const recording = join(captures, "conv-a", "web-2026-08-01T08-00-00.mp4");
    const attachment = statePath(dir, ".intentic/records/artifacts/", "attachments", "report.pdf");
    for (const path of [join(captures, "old.png"), join(captures, "named.png"), recording, attachment]) {
        await aged(path, 40 * DAY);
    }
    await aged(join(captures, "fresh.png"), DAY);
    // The conversations' own copies of what they showed age the same way.
    const shown = statePath(dir, ".intentic/records/artifacts/", "shown");
    await aged(join(shown, "conv-a/0a/old.png"), 40 * DAY);
    await aged(join(shown, "conv-b/0b/named.png"), 40 * DAY);
    await aged(join(shown, "conv-b/0c/fresh.png"), DAY);

    const named = ["browser/named.png", "shown/conv-b/0b/named.png"].map((path) => `.intentic/records/artifacts/${path}`);
    expect(await removeAgedCaptures(dir, NOW - 30 * DAY, async () => new Set(named))).toBe(2);

    expect((await readdir(captures)).toSorted()).toEqual(["conv-a", "fresh.png", "named.png"]);
    expect([existsSync(recording), existsSync(attachment)]).toEqual([true, true]);
    expect([await readdir(shown), (await readdir(join(shown, "conv-b"))).toSorted()]).toEqual([["conv-b"], ["0b", "0c"]]);
});
