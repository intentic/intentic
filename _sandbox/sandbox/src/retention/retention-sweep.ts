import { readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { RetentionSettings } from "@intentic/sandbox-contract/schemas/data-protection";
import { SHOWN_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import type { Logger } from "pino";
import { browserOutputDir } from "../browser/cast/browser-artifacts.js";
import type { TranscriptRetentionResult } from "../conversations/registry/transcript-retention.js";
import type { WorkspaceHistory } from "../history/history.js";
import type { PrivacyImageArchive } from "../privacy/privacy-images.js";
import type { PrivacyVault } from "../privacy/privacy-vault.js";
import { logsRoot } from "../seams/logs-root.js";
import { statePath } from "../state-paths.js";
import { DAY_MS } from "../system/chore-clock.js";
import { removeAgedFiles } from "./aged-files.js";

// THE DATA RETENTION SWEEP (2026-10-13): settings.retention made real. Each positive `*Days` DELETES the copies of one
// kind older than that many days, for good: nothing is archived or moved to a trash first, since a copy kept anywhere
// is a copy a person asked to be forgotten is still in. Zero runs nothing. The defaults are the setting's own
// (data-protection.ts). Each kind is applied by the code that owns its store:
// - transcripts: conversations/registry/transcript-retention.ts (a conversation and every copy of what was said in it)
// - restore points: history/restore-point-retention.ts (the workspace snapshots, cut with git's shallow boundary)
// - privacy vault: privacy/privacy-vault.ts `expire` (values not seen since), with the masked pictures beside it
// - caches: the converted documents, page renders and thumbnails under .intentic/local/cache, by write time
// - raw output: the untrimmed command output and the pane captures under /history/logs, by write time
// - listening: a stopped listening session's folder, its transcript with it, `transcriptDays` after it stopped
//   (hosts/audio/listening.ts `expire`)
// - recordings: a stopped listening session's recorded sound, by when it stopped, and the recordings of agents' browsing,
//   by write time (browser/media/recordings.ts)
// - camera frames: a stopped watching session's folder (its frames, events and record) and the snapshots agents took, by
//   when they stopped or were taken (hosts/camera/watching.ts `expire`, watching-store.ts)
// - screenshots: the browser's captures (browser/cast/browser-artifacts.ts) and the copies of those a conversation showed
//   (agent/tools/shown-pictures.ts), by write time, those a message names aside
// - activity: the activity record's entries, by when each was written (activity/activity-store.ts `expire`)
// Each run answers what it deleted per kind (a RetentionPass), which is logged and handed to `record`, the seam an
// audit trail connects to.

// Which retention setting each kind reads.
const SETTING = {
    transcripts: "transcriptDays",
    restorePoints: "restorePointKeepDays",
    privacyVault: "privacyVaultDays",
    caches: "cacheKeepDays",
    rawOutput: "rawOutputKeepDays",
    listening: "transcriptDays",
    recordings: "recordingKeepDays",
    cameraFrames: "cameraFrameKeepDays",
    screenshots: "screenshotKeepDays",
    activity: "activityKeepDays",
} as const satisfies Record<string, keyof RetentionSettings>;

export type RetentionKind = keyof typeof SETTING;

// SAFETY: the keys are read off SETTING itself, which defines the kinds.
export const RETENTION_KINDS = Object.keys(SETTING) as readonly RetentionKind[];

export interface RetentionPass {
    readonly kind: RetentionKind;
    readonly days: number;
    // Epoch ms; what was older than this went.
    readonly before: number;
    // How many it deleted: conversations, snapshots, vault values and masked pictures, entries, or files.
    readonly deleted: number;
    // Conversations kept this time because removing their checkout failed; the next run tries again.
    readonly failed?: number;
    // The deleted conversations' ids, for an audit record. Ids only: nothing they said.
    readonly ids?: readonly string[];
}

export interface RetentionDeps {
    readonly settings: () => Promise<RetentionSettings>;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly transcripts: (now: number, maxAgeMs: number) => Promise<TranscriptRetentionResult>;
    readonly history: Pick<WorkspaceHistory, "prune">;
    readonly vault: Pick<PrivacyVault, "expire">;
    readonly images: Pick<PrivacyImageArchive, "expire">;
    // The folders `cacheKeepDays` and `rawOutputKeepDays` empty by age; read at each run, since overlays come and go.
    readonly cacheDirs: () => Promise<readonly string[]>;
    readonly rawOutputDirs: () => Promise<readonly string[]>;
    // Stopped listening sessions from before an instant: whole folders, or only their recordings; answers their ids.
    readonly listening: (what: "transcripts" | "recordings", before: number) => Promise<readonly string[]>;
    // Stopped watching sessions' folders and snapshots from before an instant; answers what went.
    readonly cameraFrames: (before: number) => Promise<readonly string[]>;
    // Recordings of agents' browsing from before an instant; answers the files that went.
    readonly browserRecordings: (before: number) => Promise<readonly string[]>;
    // Browser captures written before an instant that no message names, and the activity record's entries from before it;
    // each answers how many went.
    readonly screenshots: (before: number) => Promise<number>;
    readonly activity: (before: number) => Promise<number>;
    // Each pass that ran, as it finishes; where an audit trail is connected.
    readonly record?: (pass: RetentionPass) => void;
}

const sumAgedFiles = async (dirs: readonly string[], before: number): Promise<number> => {
    let deleted = 0;
    for (const dir of dirs) {
        deleted += await removeAgedFiles(dir, before);
    }
    return deleted;
};

const runKind = async (deps: RetentionDeps, kind: RetentionKind, days: number, now: number): Promise<RetentionPass> => {
    const before = now - days * DAY_MS;
    const base = { kind, days, before };
    switch (kind) {
        case "transcripts": {
            const { deleted, failed } = await deps.transcripts(now, days * DAY_MS);
            const pass: RetentionPass = { ...base, deleted: deleted.length, ids: deleted };
            return failed > 0 ? { ...pass, failed } : pass;
        }
        case "restorePoints":
            return { ...base, deleted: await deps.history.prune(before) };
        case "privacyVault":
            return { ...base, deleted: (await deps.vault.expire(new Date(before))) + (await deps.images.expire(new Date(before))) };
        case "caches":
            return { ...base, deleted: await sumAgedFiles(await deps.cacheDirs(), before) };
        case "rawOutput":
            return { ...base, deleted: await sumAgedFiles(await deps.rawOutputDirs(), before) };
        case "listening": {
            const ids = await deps.listening("transcripts", before);
            return { ...base, deleted: ids.length, ids };
        }
        case "recordings": {
            const ids = [...(await deps.listening("recordings", before)), ...(await deps.browserRecordings(before))];
            return { ...base, deleted: ids.length, ids };
        }
        case "cameraFrames": {
            const ids = await deps.cameraFrames(before);
            return { ...base, deleted: ids.length, ids };
        }
        case "screenshots":
            return { ...base, deleted: await deps.screenshots(before) };
        case "activity":
            return { ...base, deleted: await deps.activity(before) };
    }
};

// Applies every positive setting among `kinds`; answers the passes that ran. One kind failing is logged and the rest
// still run.
export const runRetentionSweep = async (deps: RetentionDeps, kinds: readonly RetentionKind[] = RETENTION_KINDS): Promise<RetentionPass[]> => {
    const settings = await deps.settings();
    const now = deps.now();
    const passes: RetentionPass[] = [];
    for (const kind of kinds) {
        const days = settings[SETTING[kind]];
        if (days <= 0) {
            continue;
        }
        try {
            const pass = await runKind(deps, kind, days, now);
            passes.push(pass);
            deps.record?.(pass);
            if (pass.deleted > 0 || pass.failed !== undefined) {
                deps.logger.info({ retention: pass }, `retention: deleted ${String(pass.deleted)} past ${String(days)} days (${kind})`);
            }
        } catch (error) {
            deps.logger.warn({ err: error, kind, days }, "retention: a sweep failed, it runs again at the next one");
        }
    }
    return passes;
};

// The browser's captures and the copies of the pictures conversations showed (agent/tools/shown-pictures.ts) written
// before `before`, save those a conversation's message names. Of the browser's folder its own files only: below it are the
// conversations' recordings. `named` reads every conversation's record, so it is asked only once there is something to delete.
export const removeAgedCaptures = async (workspaceRoot: string, before: number, named: () => Promise<ReadonlySet<string>>): Promise<number> => {
    const captures = browserOutputDir(workspaceRoot);
    let asked: Promise<ReadonlySet<string>> | undefined;
    const isNamed = async (path: string): Promise<boolean> => (await (asked ??= named())).has(relative(workspaceRoot, path));
    return (
        (await removeAgedFiles(captures, before, async (path) => dirname(path) !== captures || (await isNamed(path)))) +
        (await removeAgedFiles(join(workspaceRoot, SHOWN_DIR), before, isNamed))
    );
};

// The caches `cacheKeepDays` ages: what fileq made of documents (text read out of PDFs and office files, OCR of scans,
// page renders) and the daemon's own renderings of conversation blobs and pictures. Models and indexes stay.
export const cacheDirsOf = (workspaceRoot: string): string[] =>
    ["derived", "derived-blobs", "rendered", "thumbnails"].map((name) => statePath(workspaceRoot, ".intentic/local/cache/", name));

// Where raw command output sits: the untrimmed output the output cleaners keep (raw-output), their repeat detector's
// copies (output-cache), the terminals' pane captures, and the same three in every fenced turn's overlay.
export const rawOutputDirsOf = async (historyRoot: string): Promise<string[]> => {
    const groups = ["raw-output", "output-cache", "terminals"];
    const overlays = (await readdir(join(historyRoot, "overlays")).catch(undefinedIfMissing)) ?? [];
    return [logsRoot(historyRoot), ...overlays.map((overlay) => join(historyRoot, "overlays", overlay, "logs"))].flatMap((root) =>
        groups.map((group) => join(root, group)),
    );
};
