import { execFile } from "node:child_process";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import { statePath, stateRelPath } from "../../state-paths.js";
import { createWorkspaceTrash } from "../files/trash/workspace-trash.js";

// Garbage collection for everything under `.intentic` classified as disposable; the state table says what a tree is,
// this decides what happens to it. Every rule is derived from a class, not a judgment about content:
// - tmp/ (derived scratch) is emptied at boot, when nothing can be mid-write
// - the pnpm store is pruned via pnpm's own unreferenced-blob definition of garbage
// - browser screenshots age out after 30 days, those a message still names aside
// - the file view's trash ages out after a day, its Undo window
// - what a removed feature left behind is deleted at boot, once nothing can be writing it

// Screenshots older than this are deleted; attachments and reports in artifacts/ stay untouched.
const SCREENSHOT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

// The iq index, its churn folds and its vector cache, removed with iq (2026-11-18): about 1.2 GB on a workspace the size of
// Intentic's own, which nothing reads or writes any more. A name below the cache folder; a file's covers its SQLite
// `-wal` and `-shm`.
const RETIRED_CACHES: readonly string[] = ["iq", "iq-churn", "iq-vectors.db", "iq-vectors.db-wal", "iq-vectors.db-shm"];

// Ceiling on `pnpm store prune` per boot, so a hung child can't hold the boot sweep's promise forever.
const PRUNE_TIMEOUT_MS = 5 * 60 * 1000;

const remove = async (path: string, log: Logger, what: string): Promise<void> => {
    try {
        await rm(path, { recursive: true, force: true });
    } catch (error) {
        // A busy file or stray permission fails just this target, not the whole sweep.
        log.warn({ err: error, path }, `state janitor: could not remove ${what}`);
    }
};

// Empties without removing the directory itself, which other writers mkdir -p around; deleting it mid-boot would race
// them.
const emptyDir = async (dir: string, log: Logger, what: string): Promise<void> => {
    const entries = await readdir(dir).catch(() => [] as string[]);
    await Promise.all(entries.map((entry) => remove(join(dir, entry), log, what)));
};

// Top-level files only, the shape both capture dirs have: @playwright/mcp writes flat page-*/console-* files alongside
// named shots.
const sweepAgedCaptures = async (dir: string, now: number, log: Logger, named: () => Promise<ReadonlySet<string>>): Promise<void> => {
    const entries = await readdir(dir).catch(() => [] as string[]);
    const looked = await Promise.all(
        entries.map(async (entry) => {
            const stats = await stat(join(dir, entry)).catch(() => undefined);
            return stats?.isFile() === true && now - stats.mtimeMs > SCREENSHOT_RETENTION_MS ? [entry] : [];
        }),
    );
    const aged = looked.flat();
    // Asked only once there is something to delete: the first answer reads every conversation's record.
    const spare = aged.length === 0 ? new Set<string>() : await named();
    await Promise.all(
        aged.filter((entry) => !spare.has(stateRelPath(".intentic/records/artifacts/", "browser", entry))).map((entry) => remove(join(dir, entry), log, "an aged browser capture")),
    );
};

// Prunes a pnpm store; only removes blobs no node_modules links, so a missing pnpm costs nothing but disk. Resolves
// whether the prune ran, never rejects: the boot sweep carries on either way, the storage clean counts a failure.
export const pruneStore = (storeDir: string, log: Logger): Promise<boolean> =>
    new Promise((resolve) => {
        execFile("pnpm", ["store", "prune", "--store-dir", storeDir], { timeout: PRUNE_TIMEOUT_MS }, (error) => {
            if (error !== null) {
                log.info({ err: error }, "state janitor: pnpm store prune skipped");
            }
            resolve(error === null);
        });
    });

// Boot sweep: scratch and the pnpm store, where "since last boot" is the natural cadence and mid-flight sweeping would
// race a writer.
export const sweepStateAtBoot = async (workspaceRoot: string, log: Logger): Promise<void> => {
    await emptyDir(statePath(workspaceRoot, ".intentic/local/tmp/"), log, "boot scratch");
    await Promise.all(RETIRED_CACHES.map((name) => remove(statePath(workspaceRoot, ".intentic/local/cache/", name), log, "a retired cache")));
    const storeDir = statePath(workspaceRoot, ".intentic/local/.pnpm-store/");
    if ((await stat(storeDir).catch(() => undefined))?.isDirectory() === true) {
        await pruneStore(storeDir, log);
    }
};

// The recurring half; cheap enough to run hourly, as a chore on the housekeeping clock (bootstrap/boot-chores.ts).
// `named` answers which artifacts the conversations' messages name (sessions/record/named-artifacts.ts).
export const sweepAgedState = async (workspaceRoot: string, now: number, log: Logger, named: () => Promise<ReadonlySet<string>>): Promise<void> => {
    await sweepAgedCaptures(statePath(workspaceRoot, ".intentic/records/artifacts/", "browser"), now, log, named);
    await createWorkspaceTrash(statePath(workspaceRoot, ".intentic/local/trash/")).sweep(now);
};
