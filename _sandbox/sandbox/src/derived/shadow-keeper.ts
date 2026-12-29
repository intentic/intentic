import type { BigIntStats, Dirent } from "node:fs";
import { lstat, open, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Delayer } from "@intentic/base/async";
import { isMissing, undefinedIfMissing } from "@intentic/base/errors";
import { parseJsonWith } from "@intentic/base/json";
import { DERIVED_SHADOWS_DIR, STATE_DIR } from "@intentic/constants";
import { documentFormatOf } from "@intentic/fileq/formats";
import { ocrCapOf, parseSidecarFront, sidecarPathFor, sourceStatOf, sourceUnchanged } from "@intentic/fileq/sidecar";
import { IGNORED_DIRS, isAgentWorktreePath, isBrowserProfilePath, isReferencePath } from "@intentic/workspace-ignore";
import type { Logger } from "pino";
import { z } from "zod";
import { onPath } from "../image/on-path.js";
import { defaultExec, FILEQ_MAX_BUFFER, isMissingBinary, runFailure, stdoutOf, withFileqSlot, type ExecFn } from "./fileq.js";

// Maintain searchable document shadows at boot and on debounced file changes; stale means size/mtime, deriver stamp or OCR page cap differs.
// One low-priority fileq child shares slots behind interactive renders; fileq hashes before rendering and retries refused files only after changes.
// Skip ignored/internal/ref/worktree/profile paths, oversized files, and report workspaces above MAX_DOCUMENTS rather than grinding through them.
// KEEPER_OCR_PAGES exceeds interactive depth; missing-OCR shadows remain valid until the pack changes their stamp.

export const KEEPER_OCR_PAGES = 500;
const MAX_DOCUMENTS = 20_000;
const MAX_BYTES = 200 * 1024 * 1024;
// Files per fileq run: one Node start per batch, short enough that a turned-off setting or a stop lands soon.
const BATCH = 8;
// Generous: a batch can hold a long scan being OCR'd page by page, and nobody is waiting on it.
const BATCH_TIMEOUT_MS = 2 * 60 * 60 * 1000;
// Saves come in bursts (an editor's temp file, a sync client); one render per burst.
const CHANGE_DEBOUNCE_MS = 2_000;
// After a batch too big to name: one sweep, once the burst (a clone, an unpacked archive) has settled.
const OVERFLOW_SWEEP_MS = 30_000;
// Front matter only; its notes can run long, and a shadow's body can be megabytes.
const HEAD_BYTES = 64 * 1024;

export interface ShadowKeeperDeps {
    readonly root: string;
    /** The sandbox setting; read before every sweep and every batch, so turning it off stops the work in hand. */
    readonly enabled: () => Promise<boolean>;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly exec?: ExecFn;
    readonly limits?: { readonly maxDocuments?: number; readonly maxBytes?: number; readonly debounceMs?: number };
}

export interface SweepReport {
    readonly state: "done" | "off" | "too-many" | "no-fileq" | "stopped";
    /** Documents found in the walk (capped at maxDocuments + 1). */
    readonly documents: number;
    /** Documents that needed a render and were handed to fileq. */
    readonly queued: number;
    readonly removed: number;
}

export interface ShadowKeeper {
    readonly sweep: () => Promise<SweepReport>;
    /** One watcher batch, workspace-relative; an empty batch means "too many to name", and books a sweep instead. */
    readonly changed: (paths: readonly string[]) => void;
    /** The setting may have moved: a keeper that was off and is now on sweeps. */
    readonly reconsider: () => Promise<void>;
    /** Settles once every change heard so far and every render queued has been applied. */
    readonly idle: () => Promise<void>;
    readonly stop: () => void;
}

// What `fileq derive --json` prints per file, and what `fileq stamps` prints once.
const OutcomeLineSchema = z.object({ kind: z.string(), relPath: z.string().optional(), reason: z.string().optional() });
const StampsSchema = z.record(z.string(), z.string());

// A run stopped halfway (the switch, the time limit, too much output) leaves its last line cut short, which says nothing.
const outcomesOf = (stdout: string): z.infer<typeof OutcomeLineSchema>[] => stdout.split("\n").flatMap((line) => parseJsonWith(line, OutcomeLineSchema) ?? []);

const isSkipped = (relPath: string): boolean =>
    relPath.split("/").some((segment) => IGNORED_DIRS.has(segment) || segment === STATE_DIR) ||
    isReferencePath(relPath) ||
    isAgentWorktreePath(relPath) ||
    isBrowserProfilePath(relPath);

const statKey = (stats: BigIntStats): string => {
    const { size, mtime } = sourceStatOf(stats);
    return `${size} ${mtime}`;
};

const statOf = (path: string): Promise<BigIntStats | undefined> => stat(path, { bigint: true }).catch(undefinedIfMissing);

// Undefined when the path is gone; the stats otherwise, including for a path this process cannot read.
const presenceOf = async (path: string): Promise<{ readonly gone: boolean; readonly isFile: boolean }> => {
    try {
        return { gone: false, isFile: (await lstat(path)).isFile() };
    } catch (error) {
        return { gone: isMissing(error), isFile: false };
    }
};

// The shadow's front matter, read without its body; undefined when there is no shadow.
const readHead = async (path: string): Promise<string | undefined> => {
    const handle = await open(path, "r").catch(undefinedIfMissing);
    if (handle === undefined) {
        return undefined;
    }
    try {
        const buffer = Buffer.alloc(HEAD_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
        return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
        await handle.close();
    }
};

const listDir = (dir: string): Promise<Dirent[]> => readdir(dir, { withFileTypes: true }).catch((): Dirent[] => []);

interface FileqRun {
    readonly exec: ExecFn;
    readonly root: string;
    readonly env: NodeJS.ProcessEnv;
    readonly logger: ShadowKeeperDeps["logger"];
    readonly signal: AbortSignal;
}

// One `fileq derive` of a batch, nice'd where `nice` exists, in a background slot; answers what it printed. Throws only
// when there is no fileq to run.
const deriveBatch = async (run: FileqRun, batch: readonly string[]): Promise<string> => {
    const args = ["derive", "--json", "--ocr-pages", String(KEEPER_OCR_PAGES), ...batch];
    const nice = await onPath("nice");
    const options = { timeout: BATCH_TIMEOUT_MS, maxBuffer: FILEQ_MAX_BUFFER, cwd: run.root, env: run.env, signal: run.signal };
    try {
        const child = (): Promise<{ stdout: string }> => (nice ? run.exec("nice", ["-n", "19", "fileq", ...args], options) : run.exec("fileq", args, options));
        return (await withFileqSlot(child, "background")).stdout;
    } catch (error) {
        // Stopped on purpose: the files it had not finished are asked for again when they change or on the next sweep.
        if (run.signal.aborted) {
            return stdoutOf(error);
        }
        if (isMissingBinary(error)) {
            throw error;
        }
        // Exit 1 is "nothing here was derivable", and its lines still say which; anything else ends this batch.
        const failure = runFailure(error);
        if (failure !== undefined) {
            run.logger.warn({ files: batch.length, failure }, "shadow keeper: a fileq run failed; its files are tried again when they change");
        }
        return stdoutOf(error);
    }
};

// Shadows whose file is gone, removed: any shadow, a picture's someone opened as much as a document's. Answers how many.
const pruneOrphans = async (root: string, derivedRoot: string, isStopped: () => boolean): Promise<number> => {
    let removed = 0;
    const walk = async (dir: string, rel: string): Promise<void> => {
        for (const entry of await listDir(dir)) {
            // `.by-hash` (the content cache) and `.gitignore` are fileq's own, not shadows.
            if (isStopped() || (rel === "" && entry.name.startsWith("."))) {
                continue;
            }
            const relPath = rel === "" ? entry.name : `${rel}/${entry.name}`;
            if (entry.isDirectory()) {
                await walk(join(dir, entry.name), relPath);
            } else if (entry.name.endsWith(".md") && (await presenceOf(join(root, relPath.slice(0, -3)))).gone) {
                await rm(join(dir, entry.name), { force: true });
                removed += 1;
            }
        }
    };
    await walk(derivedRoot, "");
    return removed;
};

export const createShadowKeeper = (deps: ShadowKeeperDeps): ShadowKeeper => {
    const exec = deps.exec ?? defaultExec;
    const maxDocuments = deps.limits?.maxDocuments ?? MAX_DOCUMENTS;
    const maxBytes = BigInt(deps.limits?.maxBytes ?? MAX_BYTES);
    const derivedRoot = join(deps.root, DERIVED_SHADOWS_DIR);
    const childEnv = { ...process.env, WORKSPACE_ROOT: deps.root };
    let stamps: Record<string, string> = {};
    let stopped = false;
    // relPath → the stat fileq refused it at; not asked again until the file changes.
    const refused = new Map<string, string>();
    // Keep the revision from the freshness check. A save may finish during conversion.
    const queue = new Map<string, string>();
    let draining: Promise<void> | undefined;
    const pendingChanges = new Set<string>();
    let settling: Promise<void> | undefined;
    const debounce = new Delayer<void>(deps.limits?.debounceMs ?? CHANGE_DEBOUNCE_MS, { unref: true });
    const overflow = new Delayer<SweepReport>(OVERFLOW_SWEEP_MS, { unref: true });
    // What the last sweep found the setting to be; `reconsider` sweeps on its way from off to on.
    let lastState: SweepReport["state"] | undefined;
    // The fileq run in hand, stopped when the keeper stops or the setting goes off: a batch can be hours of OCR.
    let current: AbortController | undefined;

    // Whether a document's shadow must be rendered (again): the whole hash-free freshness test.
    const collectStale = async (relPath: string, stale: Map<string, string>): Promise<void> => {
        const source = await statOf(join(deps.root, relPath));
        if (source === undefined || !source.isFile() || source.size > maxBytes || refused.get(relPath) === statKey(source)) {
            return;
        }
        const head = await readHead(sidecarPathFor(deps.root, relPath));
        if (head === undefined) {
            stale.set(relPath, statKey(source));
            return;
        }
        const front = parseSidecarFront(head);
        const stamp = stamps[documentFormatOf(relPath) ?? ""];
        const restamped = stamp !== undefined && front.deriver !== stamp;
        const shallow = (ocrCapOf(front.notes) ?? Number.POSITIVE_INFINITY) < KEEPER_OCR_PAGES;
        if (restamped || shallow || !sourceUnchanged(front, sourceStatOf(source))) {
            stale.set(relPath, statKey(source));
        }
    };

    // The shadow file, and a folder of shadows when what went was a folder of documents.
    const removeShadow = async (relPath: string): Promise<void> => {
        await rm(sidecarPathFor(deps.root, relPath), { force: true });
        await rm(join(derivedRoot, relPath), { recursive: true, force: true });
    };

    // One batch through fileq; a file it refused is remembered so it is not asked again until it changes.
    const renderBatch = async (batch: ReadonlyMap<string, string>): Promise<void> => {
        const controller = new AbortController();
        current = controller;
        let printed: string;
        try {
            printed = await deriveBatch({ exec, root: deps.root, env: childEnv, logger: deps.logger, signal: controller.signal }, [...batch.keys()]);
        } finally {
            current = undefined;
        }
        for (const outcome of outcomesOf(printed)) {
            if (outcome.kind !== "skipped" || outcome.relPath === undefined || outcome.reason === "missing") {
                continue;
            }
            const revision = batch.get(outcome.relPath);
            if (revision !== undefined) {
                refused.set(outcome.relPath, revision);
            }
        }
    };

    const drain = async (): Promise<void> => {
        while (queue.size > 0 && !stopped && (await deps.enabled())) {
            const batch = new Map<string, string>();
            for (const [relPath, revision] of queue) {
                batch.set(relPath, revision);
                queue.delete(relPath);
                if (batch.size === BATCH) {
                    break;
                }
            }
            try {
                await renderBatch(batch);
            } catch (error) {
                if (!isMissingBinary(error)) {
                    deps.logger.warn({ err: error, files: batch.size }, "shadow keeper: a batch's outcome could not be recorded; its files are tried again when they change");
                    continue;
                }
                deps.logger.warn({ err: error }, "shadow keeper: fileq is not on PATH, so no document gets a shadow in the background");
                stopped = true;
            }
        }
        queue.clear();
    };

    const enqueue = (stale: ReadonlyMap<string, string>): Promise<void> => {
        for (const [relPath, revision] of stale) {
            queue.set(relPath, revision);
        }
        draining ??= drain().finally(() => {
            draining = undefined;
        });
        return draining;
    };

    // Every document the keeper looks after, up to one past the cap; stops descending once over it.
    const findDocuments = async (): Promise<string[]> => {
        const found: string[] = [];
        const walk = async (dir: string, rel: string): Promise<void> => {
            for (const entry of await listDir(dir)) {
                if (found.length > maxDocuments || stopped) {
                    return;
                }
                const relPath = rel === "" ? entry.name : `${rel}/${entry.name}`;
                if (entry.isSymbolicLink() || isSkipped(relPath)) {
                    continue;
                }
                if (entry.isDirectory()) {
                    await walk(join(dir, entry.name), relPath);
                } else if (entry.isFile() && documentFormatOf(relPath) !== undefined) {
                    found.push(relPath);
                }
            }
        };
        await walk(deps.root, "");
        return found;
    };

    // fileq's stamps for this image; undefined when there is no fileq to ask at all.
    const readStamps = async (): Promise<Record<string, string> | undefined> => {
        try {
            const { stdout } = await exec("fileq", ["stamps"], { timeout: 60_000, maxBuffer: 64 * 1024, cwd: deps.root, env: childEnv });
            return StampsSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}"));
        } catch (error) {
            if (isMissingBinary(error)) {
                return undefined;
            }
            deps.logger.warn({ err: error }, "shadow keeper: could not read fileq's stamps; shadows are judged by size and mtime alone");
            return {};
        }
    };

    const sweep = async (): Promise<SweepReport> => {
        if (!(await deps.enabled())) {
            return { state: "off", documents: 0, queued: 0, removed: 0 };
        }
        const read = await readStamps();
        if (read === undefined) {
            return { state: "no-fileq", documents: 0, queued: 0, removed: 0 };
        }
        stamps = read;
        const removed = await pruneOrphans(deps.root, derivedRoot, () => stopped);
        const documents = await findDocuments();
        if (documents.length > maxDocuments) {
            deps.logger.warn(
                { root: deps.root, cap: maxDocuments },
                "shadow keeper: this workspace holds more documents than the keeper sweeps; only documents that change get a shadow, the rest when someone reads them",
            );
            return { state: "too-many", documents: documents.length, queued: 0, removed };
        }
        const stale = new Map<string, string>();
        for (const relPath of documents) {
            if (!stopped) {
                await collectStale(relPath, stale);
            }
        }
        deps.logger.info({ documents: documents.length, stale: stale.size, removed }, "shadow keeper: swept the workspace's documents");
        await enqueue(stale);
        // Switched off while it rendered, it left work undone, which switching back on sweeps for again.
        const state = stopped ? "stopped" : (await deps.enabled()) ? "done" : "off";
        return { state, documents: documents.length, queued: stale.size, removed };
    };

    const settleChanges = async (): Promise<void> => {
        const paths = [...pendingChanges];
        pendingChanges.clear();
        if (!(await deps.enabled())) {
            return;
        }
        const render = new Map<string, string>();
        for (const relPath of paths) {
            const presence = await presenceOf(join(deps.root, relPath));
            if (presence.gone) {
                refused.delete(relPath);
                queue.delete(relPath);
                await removeShadow(relPath);
            } else if (presence.isFile && documentFormatOf(relPath) !== undefined) {
                await collectStale(relPath, render);
            }
        }
        await enqueue(render);
    };

    const guardedSweep = async (): Promise<SweepReport> => {
        const report = await sweep().catch((err): SweepReport => {
            deps.logger.warn({ err }, "shadow keeper: the sweep failed");
            return { state: "stopped", documents: 0, queued: 0, removed: 0 };
        });
        lastState = report.state;
        return report;
    };

    const changed = (paths: readonly string[]): void => {
        if (paths.length === 0 && !stopped) {
            void overflow.trigger(guardedSweep);
            return;
        }
        // Documents for a render or a removal; any other path that went may be a folder that held some.
        for (const relPath of paths) {
            if (!stopped && !isSkipped(relPath)) {
                pendingChanges.add(relPath);
            }
        }
        if (pendingChanges.size === 0) {
            return;
        }
        // The window's own promise: every change heard inside one window settles together.
        settling = debounce.trigger(settleChanges).catch((err) => deps.logger.warn({ err }, "shadow keeper: a change could not be applied"));
    };

    return {
        sweep: guardedSweep,
        reconsider: async () => {
            if (!(await deps.enabled())) {
                // Off now: the run in hand stops rather than finishing its batch, and switching back on sweeps again
                // for whatever it and the queue behind it left undone.
                current?.abort();
                lastState = "off";
                return;
            }
            if (lastState === "off" && !stopped) {
                await guardedSweep();
            }
        },
        changed,
        idle: async () => {
            await settling;
            await draining;
        },
        stop: () => {
            stopped = true;
            current?.abort();
            queue.clear();
            debounce.dispose();
            overflow.dispose();
        },
    };
};
