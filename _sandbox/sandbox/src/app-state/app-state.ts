import { realpath, statfs } from "node:fs/promises";
import { within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type {
    AppStateList,
    AppStateRestoreResult,
    AppStateRootChange,
    AppStateSnapshot,
    AppStateTakeResult,
    AppStateTrigger,
} from "@intentic/sandbox-contract/schemas/app-state";
import type { Logger } from "pino";
import { opt } from "../opt.js";
import { type AppStateRootSpec, takenBy } from "./app-state-roots.js";
import { holdersOf, type ProcessFiles, readOpenFiles } from "./open-files.js";
import { DEFAULT_RETENTION, type RetainedSnapshot, type RetentionPolicy, snapshotsToKeep, uniqueBytes } from "./retention.js";
import {
    applyRestore,
    captureSnapshot,
    clearIncoming,
    clearOrphans,
    planRootRestores,
    readManifests,
    removeSnapshots,
    type RootRestore,
    type SnapshotManifest,
    snapshotId,
} from "./snapshot-store.js";

/* APP-STATE SNAPSHOTS (2026-12-07). Before every agent turn the sandbox snapshots its app state (app-state-roots.ts),
 * so whatever a turn does to a browser profile or an app's settings can be put back like an undo. Every turn, not only
 * those given the browser or the desktop: any turn with a shell can delete ~/.config, and a turn that changed nothing
 * costs a walk of the roots, since a snapshot equal to the newest is not written again, and one that changed a few
 * files costs those files and a list. Turns that start together share one capture. One capture or restore runs at a
 * time, so a restore never interleaves with a snapshot of half of it.
 * Only the daemon holding the container's claim writes the store: the roots are the container's, and a second daemon
 * (a guest on the same volumes, or one an agent started to run the code) would clear the owner's half-built capture
 * and prune its snapshots by a clock of its own. Such a daemon takes nothing before its turns and refuses take and
 * restore, but may list. */

export interface AppStateDeps {
    // `app-state/` on the history volume.
    readonly store: string;
    readonly specs: readonly AppStateRootSpec[];
    readonly logger: Logger;
    readonly now?: () => number;
    readonly policy?: RetentionPolicy;
    readonly openFiles?: () => Promise<readonly ProcessFiles[]>;
    // Free bytes on the store's volume; undefined when it cannot be read.
    readonly freeBytes?: () => Promise<number | undefined>;
    // Why this daemon may not write the store, or undefined when it may; absent, it may.
    readonly notOwner?: () => Promise<string | undefined>;
}

export interface AppState {
    // Resolves once a snapshot holds the state as the turn found it, or after `TURN_WAIT_MS`; never rejects.
    readonly beforeTurn: (conversationId: string | undefined) => Promise<void>;
    readonly take: (trigger: AppStateTrigger, extra?: { readonly note?: string; readonly conversationId?: string }) => Promise<AppStateTakeResult>;
    readonly list: () => Promise<AppStateList>;
    readonly restore: (input: { readonly id: string; readonly roots?: readonly string[] | undefined; readonly dryRun?: boolean | undefined }) => Promise<AppStateRestoreResult>;
}

// The longest a turn waits for its snapshot before starting anyway: a disk that stalls must not stall every turn.
const TURN_WAIT_MS = 20_000;
// Below this much free space on the history volume no snapshot is taken.
const MIN_FREE_BYTES = 1024 ** 3;

export class AppStateSnapshotMissing extends Error {}
export class AppStateRootUnknown extends Error {}
export class AppStateNotOwner extends Error {}

const retained = (manifest: SnapshotManifest): RetainedSnapshot => ({ id: manifest.id, takenAt: manifest.takenAt, files: manifest.entries });

const summaryOf = (manifest: SnapshotManifest): AppStateSnapshot => ({
    id: manifest.id,
    takenAt: manifest.takenAt,
    trigger: manifest.trigger,
    ...opt("conversationId", manifest.conversationId),
    ...opt("note", manifest.note),
    roots: manifest.roots.map(({ id }) => {
        const files = manifest.entries.filter((entry) => entry.root === id && entry.kind === "file");
        return { id, files: files.length, bytes: files.reduce((total, entry) => total + entry.size, 0) };
    }),
    wrote: manifest.wrote,
    unsettled: [...manifest.unsettled],
});

const changeOf = ({ spec, plan }: RootRestore): AppStateRootChange => ({
    root: spec.id,
    write: plan.create.length + plan.settle.length,
    remove: plan.gone,
    unchanged: plan.unchanged,
    sample: [...plan.remove.map((entry) => `- ${entry.path}`), ...plan.create.map((entry) => `+ ${entry.path}`)].slice(0, 20),
});

const volumeFree = async (path: string): Promise<number | undefined> => {
    try {
        const stats = await statfs(path);
        return stats.bavail * stats.bsize;
    } catch {
        // a volume statfs cannot read leaves the free-space guard off; a copy onto a full disk still fails.
        return undefined;
    }
};

interface RestoreContext {
    readonly store: string;
    readonly specs: readonly AppStateRootSpec[];
    readonly logger: Logger;
    readonly openFiles: () => Promise<readonly ProcessFiles[]>;
    readonly held: readonly SnapshotManifest[];
    // A snapshot of the state the restore replaces; the caller already holds the queue.
    readonly safetySnapshot: (note: string) => Promise<AppStateTakeResult>;
}

const restoreFrom = async (context: RestoreContext, input: Parameters<AppState["restore"]>[0]): Promise<AppStateRestoreResult> => {
    const manifest = context.held.find((candidate) => candidate.id === input.id);
    if (manifest === undefined) {
        throw new AppStateSnapshotMissing(`no app-state snapshot ${input.id}; \`app-state list\` names the kept ones`);
    }
    const unknown = (input.roots ?? []).filter((root) => !manifest.roots.some((held) => held.id === root));
    if (unknown.length > 0) {
        throw new AppStateRootUnknown(`snapshot ${input.id} holds no root ${unknown.join(", ")}; it holds ${manifest.roots.map((root) => root.id).join(", ")}`);
    }
    const chosen = context.specs.filter(
        (spec) => manifest.roots.some((held) => held.id === spec.id) && (input.roots === undefined || input.roots.includes(spec.id)),
    );
    // A home folder may be a link to the volume (homes/place-homes.ts), and the kernel names an open file by where it is.
    const read = [...chosen, ...(await Promise.all(chosen.map(async (spec) => ({ ...spec, path: await realpath(spec.path).catch(() => spec.path) }))))];
    const holders = async () => holdersOf(await context.openFiles(), (path) => takenBy(read, path));
    const blocking = await holders();
    const plans = await planRootRestores(manifest, chosen);
    if (input.dryRun === true) {
        return { outcome: "planned", changes: plans.map(changeOf), holders: blocking };
    }
    if (blocking.length > 0) {
        return { outcome: "blocked", holders: blocking };
    }
    const safety = await context.safetySnapshot(`before restoring ${manifest.id}`);
    // Again after the safety snapshot, which can take a while: an app opened meanwhile still holds it up.
    const late = await holders();
    if (late.length > 0) {
        return { outcome: "blocked", holders: late };
    }
    await applyRestore(context.store, manifest.id, plans);
    context.logger.info({ id: manifest.id, safety: safety.snapshot.id, roots: chosen.map((spec) => spec.id) }, "app-state: restored");
    return { outcome: "restored", changes: plans.map(changeOf), safety: safety.snapshot.id };
};

// Waits for `capture` up to TURN_WAIT_MS, saying in the log what it did not get.
const awaitTurnCapture = async (capture: Promise<unknown>, logger: Logger, conversationId: string | undefined): Promise<void> => {
    const settled = (async () => {
        try {
            await capture;
        } catch (error) {
            logger.warn({ err: error, conversationId }, "app-state: no snapshot before this turn");
        }
        return true;
    })();
    if (!(await within(settled, TURN_WAIT_MS, false, { unref: true }))) {
        logger.warn({ conversationId, waitMs: TURN_WAIT_MS }, "app-state: the turn started before its snapshot finished");
    }
};

const listOf = (
    held: readonly SnapshotManifest[],
    specs: readonly AppStateRootSpec[],
    policy: RetentionPolicy,
    lastFailure: AppStateList["lastFailure"],
): AppStateList => ({
    snapshots: held.map(summaryOf),
    roots: specs.map(({ id, path, about }) => ({ id, path, about })),
    storeBytes: uniqueBytes(held.map(retained)),
    maxBytes: policy.maxBytes,
    ...opt("lastFailure", lastFailure),
});

// One run at a time, in arrival order.
const serialQueue = (): (<T>(run: () => Promise<T>) => Promise<T>) => {
    let queue: Promise<unknown> = Promise.resolve();
    return (run) => {
        const next = queue.then(run, run);
        // the run's caller gets its failure through `next`; the queue only waits for it to end.
        queue = next.catch(() => undefined);
        return next;
    };
};

// Throws when this daemon may not write the store (`AppStateDeps.notOwner`).
const ownedBy = async (notOwner: () => Promise<string | undefined>): Promise<void> => {
    const refused = await notOwner();
    if (refused !== undefined) {
        throw new AppStateNotOwner(refused);
    }
};

// Deletes what retention lets go of and answers what stays, newest first; all of it where the deleting failed.
const pruneStore = async (
    { store, logger }: Pick<AppStateDeps, "store" | "logger">,
    held: readonly SnapshotManifest[],
    now: number,
    policy: RetentionPolicy,
): Promise<SnapshotManifest[]> => {
    const kept = new Set(snapshotsToKeep(held.map(retained), now, policy));
    const keep = held.filter((manifest) => kept.has(manifest.id));
    const drop = held.filter((manifest) => !kept.has(manifest.id));
    try {
        await removeSnapshots(store, drop, keep);
        return keep;
    } catch (error) {
        logger.warn({ err: error }, "app-state: old snapshots could not be removed, the next one tries again");
        return [...held];
    }
};

// What the capture that wrote `taken` cost, in the log.
const logTaken = (logger: Logger, taken: SnapshotManifest, ms: number, { walkedMs, reused, copied }: Awaited<ReturnType<typeof captureSnapshot>>): void =>
    logger.info(
        { id: taken.id, trigger: taken.trigger, ms: Math.round(ms), walkedMs: Math.round(walkedMs), reused, copied, wrote: taken.wrote },
        "app-state: snapshot taken",
    );

export const createAppState = (deps: AppStateDeps): AppState => {
    const { store, specs, logger } = deps;
    const now = deps.now ?? Date.now;
    const policy = deps.policy ?? DEFAULT_RETENTION;
    const openFiles = deps.openFiles ?? readOpenFiles;
    const freeBytes = deps.freeBytes ?? (() => volumeFree(store));
    const notOwner = deps.notOwner ?? (async () => undefined);
    let manifests: SnapshotManifest[] | undefined;
    let lastFailure: { readonly at: number; readonly message: string } | undefined;
    let turnCapture: Promise<AppStateTakeResult> | undefined;
    // One capture or restore at a time.
    const exclusive = serialQueue();

    const loaded = async (): Promise<SnapshotManifest[]> => {
        // A daemon that does not own the store reads it as it stands, and neither clears nor caches what the owner moves.
        if ((await notOwner()) !== undefined) {
            return readManifests(store);
        }
        if (manifests === undefined) {
            await clearIncoming(store);
            manifests = await readManifests(store);
            await clearOrphans(store, manifests);
        }
        return manifests;
    };

    const captureNow = async (trigger: AppStateTrigger, extra: { readonly note?: string; readonly conversationId?: string }): Promise<AppStateTakeResult> => {
        await ownedBy(notOwner);
        const held = await loaded();
        const free = await freeBytes();
        if (free !== undefined && free < MIN_FREE_BYTES) {
            throw new Error(`the history volume has ${Math.round(free / 1024 ** 2)} MB free, under the 1 GB a snapshot leaves room for`);
        }
        const takenAt = now();
        const meta = { id: snapshotId(takenAt), takenAt, trigger, ...opt("conversationId", extra.conversationId), ...opt("note", extra.note) };
        const started = performance.now();
        const [newest] = held;
        const result = await captureSnapshot(store, specs, meta, newest);
        const taken = result.manifest;
        // No manifest means nothing changed since `newest`, which therefore exists.
        if (taken === undefined) {
            if (newest === undefined) {
                throw new Error("the capture wrote nothing");
            }
            return { snapshot: summaryOf(newest), fresh: false };
        }
        logTaken(logger, taken, performance.now() - started, result);
        const standing = [taken, ...held];
        manifests = standing;
        // Queued behind this capture rather than part of it: a turn waits for its snapshot, not for old ones to go, and a
        // restore's own snapshot cannot let go of the one being restored.
        void exclusive(async () => {
            manifests = await pruneStore(deps, manifests ?? standing, now(), policy);
        });
        return { snapshot: summaryOf(taken), fresh: true };
    };

    // Not exclusive by itself: the caller holds the queue.
    const capture = async (trigger: AppStateTrigger, extra: { readonly note?: string; readonly conversationId?: string } = {}): Promise<AppStateTakeResult> => {
        try {
            const taken = await captureNow(trigger, extra);
            lastFailure = undefined;
            return taken;
        } catch (error) {
            lastFailure = { at: now(), message: errorMessage(error) };
            throw error;
        }
    };

    const take: AppState["take"] = (trigger, extra) => exclusive(() => capture(trigger, extra));

    const beforeTurn: AppState["beforeTurn"] = async (conversationId) => {
        if ((await notOwner()) !== undefined) {
            return;
        }
        // A capture already waiting or running for another turn started no earlier than this one: it serves both.
        turnCapture ??= take("turn", { ...opt("conversationId", conversationId) }).finally(() => {
            turnCapture = undefined;
        });
        await awaitTurnCapture(turnCapture, logger, conversationId);
    };

    const list: AppState["list"] = async () => listOf(await exclusive(loaded), specs, policy, lastFailure);

    const restore: AppState["restore"] = (input) =>
        exclusive(async () => {
            await ownedBy(notOwner);
            return restoreFrom({ store, specs, logger, openFiles, held: await loaded(), safetySnapshot: (note) => capture("restore", { note }) }, input);
        });

    return { beforeTurn, take, list, restore };
};
