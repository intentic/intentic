import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
    STORAGE_CLEANABILITY,
    type StorageCategoryId,
    type StorageCleanResult,
    type StorageReport,
    type StorageScan,
    StorageScanSchema,
} from "@intentic/sandbox-contract/schemas/metrics";
import { FLY_VOLUME_LAYOUT, FLY_VOLUME_PATH } from "@intentic/sandbox-run/fly";
import type { Logger } from "pino";
import { present } from "../../../opt.js";
import { cacheFile } from "../../../store/open-document.js";
import { type CleanDeps, cleanCategory } from "./storage-clean.js";
import { readHistorySpace } from "./checkout-admission.js";
import type { StorageRoots } from "./storage-catalog.js";
import { cloneCompaction } from "./reference-shelf/reference-clones.js";
import { type BuildOutputLookup, type EngineUsage, type ScanOptions, scanStorage } from "./storage-scan.js";
import { isAbortError } from "./storage-walk.js";
import type { RunningProgram } from "./running-programs.js";

// The one scan a daemon runs at a time, the last one it finished, and the one clean it runs at a time. The last scan is
// also kept on the history volume, so a restart or a rebuild still has an answer: an old measurement, dated, beats an
// empty card the owner has to fill with minutes of disk reads before they learn anything.

// Long enough for a million files on a busy volume; a scan that runs out answers `partial` rather than never.
const SCAN_BUDGET_MS = 120_000;
// A scan nobody waits for (storage-scan-chore.ts): one folder at a time with a pause after each, and as long as that takes.
// 45 minutes until 2026-12-28, which one sandbox's two million files outlasted: the scan ended before it reached the
// history volume, so for a week nothing said what the conversations' checkouts held.
const GENTLE_BUDGET_MS = 4 * 60 * 60_000;
const GENTLE_PACE = { concurrency: 1, restMs: 1 } as const;

export interface DiskStorage {
    readonly report: () => Promise<StorageReport>;
    // Joins the scan in flight, or starts one; resolves once it ends, with the previous result if it was cancelled. A
    // `gentle` one runs in the background unseen, and gives way to one a person asks for meanwhile.
    readonly scan: (how?: { readonly gentle?: boolean }) => Promise<StorageReport>;
    readonly cancel: () => void;
    readonly clean: (category: StorageCategoryId) => Promise<StorageCleanResult | "not cleanable" | "already cleaning">;
}

export interface DiskStorageOptions {
    // The volumes as configured; resolved to real paths per scan, since `/work` is a link on a hosted machine.
    readonly workspaceRoot: string;
    readonly historyRoot: string;
    // The container's /tmp, sized beside them; absent where this daemon runs on somebody's own machine, whose /tmp is theirs.
    readonly tmpRoot?: string;
    readonly logger: Logger;
    readonly programs: () => Promise<readonly RunningProgram[]>;
    readonly prune: (storeDir: string) => Promise<boolean>;
    // Build output inside conversation checkouts, which the scan carves out of them and a clean hands to the reaper.
    readonly buildOutputs?: BuildOutputLookup & { readonly reap: NonNullable<CleanDeps["reapBuildOutputs"]> };
    // The sandbox's own Docker, which its engine measures and prunes (capabilities/handlers/docker-storage.ts).
    readonly docker?: { readonly measure: () => Promise<EngineUsage | undefined>; readonly clean: NonNullable<CleanDeps["docker"]> };
    readonly now?: () => number;
    readonly budgetMs?: number;
}

// The real paths a walk starts from; a hosted machine links both onto its one volume, whose other residents (the
// nested Docker's data, a pnpm store at its top) fill the same disk and so are walked too.
export const resolveStorageRoots = async (workspaceRoot: string, historyRoot: string): Promise<StorageRoots> => {
    const real = (path: string): Promise<string> => realpath(path).catch(() => resolve(path));
    const [workspace, history] = await Promise.all([real(workspaceRoot), real(historyRoot)]);
    return workspace === FLY_VOLUME_LAYOUT.workspace ? { workspace, history, volume: FLY_VOLUME_PATH } : { workspace, history };
};

// Where the last finished scan is kept. A cache: one this build cannot read (a shape since changed) reads as none.
const lastScanFile = (historyRoot: string) =>
    cacheFile<StorageScan | undefined>(join(historyRoot, "storage-scan.json"), {
        parse: (raw) => StorageScanSchema.safeParse(raw).data,
        fallback: () => undefined,
    });

// The last finished scan as kept on the history volume, for a reader outside this module (the disk-pressure watch).
export const readLastStorageScan = (historyRoot: string): Promise<StorageScan | undefined> => lastScanFile(historyRoot).read();

// The one this daemon's routes serve, so a scan the housekeeping clock starts is the one the Storage card then shows.
let active: DiskStorage | undefined;
export const activeDiskStorage = (): DiskStorage | undefined => active;
export const serveDiskStorage = (storage: DiskStorage): DiskStorage => (active = storage);

const cleanDepsOf = async (options: DiskStorageOptions, now: () => number): Promise<CleanDeps> => {
    const plain: CleanDeps = {
        roots: await resolveStorageRoots(options.workspaceRoot, options.historyRoot),
        now,
        programs: options.programs,
        prune: options.prune,
        compact: cloneCompaction({ logger: options.logger }),
    };
    const deps = options.docker === undefined ? plain : { ...plain, docker: options.docker.clean };
    return options.buildOutputs === undefined
        ? deps
        : { ...deps, reapBuildOutputs: options.buildOutputs.reap, freeBytes: async () => (await readHistorySpace(options.historyRoot)).freeBytes };
};

export const createDiskStorage = (options: DiskStorageOptions): DiskStorage => {
    const now = options.now ?? Date.now;
    const kept = lastScanFile(options.historyRoot);
    let last: StorageScan | undefined;
    let scanning: { readonly controller: AbortController; readonly done: Promise<StorageReport>; readonly gentle: boolean } | undefined;
    let cleaning: Promise<unknown> | undefined;

    // A scan that finishes before the kept one is read is newer, so the read never replaces it.
    // an unreadable cache is no measurement, which is what the card shows before a first scan
    const loaded = kept.read().then((scan) => (last ??= scan), () => undefined);
    const report = async (): Promise<StorageReport> => {
        await loaded;
        return { ...(last === undefined ? {} : { scan: last }), scanning: scanning !== undefined && !scanning.gentle };
    };

    const run = async (controller: AbortController, gentle: boolean, before?: Promise<unknown>): Promise<StorageReport> => {
        // A clean mid-flight would have the scan count what is about to go; it measures the disk after instead. Read before
        // the first wait: a clean that starts later stops this scan and waits for it, so waiting for that one would hang both.
        const inFlight = cleaning;
        await before;
        await inFlight;
        try {
            const roots = { ...(await resolveStorageRoots(options.workspaceRoot, options.historyRoot)), ...present({ tmp: options.tmpRoot }) };
            const scan: ScanOptions = {
                roots,
                shown: { workspace: options.workspaceRoot, history: options.historyRoot },
                now,
                budgetMs: options.budgetMs ?? (gentle ? GENTLE_BUDGET_MS : SCAN_BUDGET_MS),
                signal: controller.signal,
                ...(gentle ? { pace: GENTLE_PACE } : {}),
                programs: options.programs,
            };
            const engine = options.docker === undefined ? scan : { ...scan, docker: options.docker.measure };
            last = await scanStorage(options.buildOutputs === undefined ? engine : { ...engine, buildOutputs: options.buildOutputs });
            options.logger.info({ outcome: last.outcome, ms: last.finishedAt - last.startedAt, unreadable: last.unreadable }, "storage: scanned the disk");
            const measured = last;
            await kept.update(() => measured).catch((error: unknown) => options.logger.warn({ err: error }, "storage: could not keep the scan"));
        } catch (error) {
            if (!isAbortError(error)) {
                throw error;
            }
        } finally {
            // One that gave way leaves the scan that replaced it standing.
            if (scanning?.controller === controller) {
                scanning = undefined;
            }
        }
        return report();
    };

    const cancel = (): void => scanning?.controller.abort();

    return {
        report,
        scan: ({ gentle = false } = {}) => {
            const current = scanning;
            if (current !== undefined && (gentle || !current.gentle)) {
                return current.done;
            }
            current?.controller.abort();
            const controller = new AbortController();
            // why the replaced scan failed is told to whoever asked for it; this one only waits for it to end
            const done = run(controller, gentle, current?.done.catch(() => undefined));
            scanning = { controller, done, gentle };
            return done;
        },
        cancel,
        clean: async (category) => {
            if (STORAGE_CLEANABILITY[category] === "none") {
                return "not cleanable";
            }
            if (cleaning !== undefined) {
                return "already cleaning";
            }
            // A scan's sizes would be wrong the moment this starts; the caller scans again once it ends.
            const stopping = scanning?.done.catch(() => undefined);
            cancel();
            const work = (async (): Promise<StorageCleanResult> => {
                await stopping;
                return cleanCategory(category, await cleanDepsOf(options, now));
            })();
            cleaning = work.catch(() => undefined);
            try {
                const result = await work;
                options.logger.info(result, "storage: cleaned a category");
                return result;
            } finally {
                cleaning = undefined;
            }
        },
    };
};
