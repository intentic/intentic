import { randomUUID } from "node:crypto";
import type { SyncChanges } from "@intentic/sandbox-contract/schemas/devices";
import { type SyncStateCopy, syncStateCopyWord } from "@intentic/sandbox-contract/sync/state-copy";
import { workspaceSyncIgnores } from "@intentic/sandbox-contract/sync/workspace-sync-ignores";
import type { Context } from "hono";
import { actorOfRequest, type AppEnv } from "../../app-env.js";
import { isPortsAlone } from "../../auth/actor.js";
import { opt } from "../../opt.js";

/* THE WORKSPACE TELLS A DEVICE WHEN IT CHANGED (2026-11-24). A device's file sync used to notice a change made here only
   by rescanning all of /work every 2 seconds (machine sync/mutagen.ts SANDBOX_POLL_SECONDS): Mutagen's Linux agent has
   no recursive watcher. Measured, that scan of ~18k entries cost 3.6% of a core around the clock, idle or not. The
   daemon already watches the tree (workspace/watch/workspace-watch.ts: one recursive watcher, batches 250 ms apart), so
   each batch holding a path the workspace session carries (sandbox-contract sync/workspace-sync-ignores.ts) moves a
   generation here, and a device holding GET /system/sync/changes open asks for a sync cycle when it does. No watch of
   its own, so no new inotify watches, and a hot file under an ignored folder (a transcript under .intentic, a build's
   dist/) moves nothing. A batch with no paths is the watcher saying "too many to name", read as a change.

   The same ask carries what this sandbox wants of the copy of its own state (state-copy.ts, 2026-12-26), beside the
   generation and never moving it, so nothing the copy does asks the workspace for a sync cycle. */

// A batch counts when any of its paths is one the workspace session carries, or when it names none (too many to list).
export const batchCarried = (paths: readonly string[], ignored: (relPath: string) => boolean = workspaceSyncIgnores): boolean =>
    paths.length === 0 || paths.some((path) => !ignored(path));

// How long a device's ask is held before it is answered with nothing new: well under any proxy's idle cut, and long
// enough that an idle sandbox costs a device one request per hold.
const SYNC_CHANGES_HOLD_MS = 25_000;

// What a device last heard: the generation and the run it counted in, and the state copy as its one word
// (syncStateCopyWord), absent from a device older than the choice.
export interface SyncHeard {
    readonly after?: number;
    readonly epoch?: string;
    readonly copy?: string;
}

export interface SyncChangeFeed {
    // Feeds one watcher batch in; the generation moves at most once per batch, however many paths it holds.
    readonly batch: (paths: readonly string[]) => void;
    // What the state copy is to say from now on (state-copy.ts).
    readonly stateCopy: (said: SyncStateCopy) => void;
    readonly current: () => SyncChanges;
    // Answers at once when anything said now differs from what was `heard`, else when that changes, at the hold's end, or
    // when the caller goes away.
    readonly next: (heard: SyncHeard, holdMs: number, signal?: AbortSignal) => Promise<SyncChanges>;
}

export const createSyncChangeFeed = (ignored: (relPath: string) => boolean = workspaceSyncIgnores, epoch: string = randomUUID()): SyncChangeFeed => {
    let generation = 0;
    // Nothing asked for and nothing refused until the setting has been read.
    let copy: SyncStateCopy = {};
    // Each held ask, and whether it is of a device that hears of the copy.
    const waiters = new Map<() => void, boolean>();
    const current = (): SyncChanges => ({ epoch, generation, stateCopy: copy });
    const upToDate = (heard: SyncHeard): boolean =>
        heard.epoch === epoch && heard.after === generation && (heard.copy === undefined || heard.copy === syncStateCopyWord(copy));
    return {
        batch: (paths) => {
            if (!batchCarried(paths, ignored)) {
                return;
            }
            generation += 1;
            for (const wake of waiters.keys()) {
                wake();
            }
        },
        stateCopy: (said) => {
            const moved = syncStateCopyWord(said) !== syncStateCopyWord(copy);
            copy = said;
            for (const [wake, hears] of moved ? waiters : []) {
                if (hears) {
                    wake();
                }
            }
        },
        current,
        next: (heard, holdMs, signal) => {
            if (!upToDate(heard) || signal?.aborted === true) {
                return Promise.resolve(current());
            }
            return new Promise((resolve) => {
                const done = (): void => {
                    clearTimeout(timer);
                    waiters.delete(done);
                    signal?.removeEventListener("abort", done);
                    resolve(current());
                };
                const timer = setTimeout(done, holdMs);
                waiters.set(done, heard.copy !== undefined);
                signal?.addEventListener("abort", done, { once: true });
            });
        },
    };
};

// The daemon's one feed, fed by the workspace watcher from boot (bootstrap/change-reactions.ts).
export const syncChangeFeed: SyncChangeFeed = createSyncChangeFeed();

// GET /system/sync/changes, held open until the feed would say something else than `after` and `copy` do. The sync token
// admits it (grants.ts, `sync: "pipe"`), so a reader holds nothing more than the generation of a tree it already syncs,
// and whether a copy of the sandbox's state is wanted beside it.
export const syncChangesRoute =
    (feed: SyncChangeFeed = syncChangeFeed, holdMs: number = SYNC_CHANGES_HOLD_MS) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        if (isPortsAlone(actorOfRequest(c))) {
            return c.json({ error: "this computer is paired for the workspace's ports alone, and is not told when its files change" }, 403);
        }
        const after = Number(c.req.query("after"));
        const heard: SyncHeard = {
            ...opt("after", Number.isSafeInteger(after) && after >= 0 ? after : undefined),
            ...opt("epoch", c.req.query("epoch")),
            ...opt("copy", c.req.query("copy")),
        };
        return c.json(await feed.next(heard, holdMs, c.req.raw.signal));
    };
