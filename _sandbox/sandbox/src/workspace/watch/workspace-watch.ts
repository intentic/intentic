import { realpathSync } from "node:fs";
import { insideRel } from "@intentic/base/contained";
import { Coalescer } from "@intentic/base/async";
import { escapeRegExp } from "@intentic/base/escape";
import { STATE_DIR } from "@intentic/constants";
import type { WorkspaceTree, WorkspaceTreeDelta } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { type AsyncSubscription, subscribe } from "@parcel/watcher";
import type { Logger } from "pino";
import { IGNORED_DIRS, isAgentWorktreePath, isBrowserProfilePath, isReferencePath, REFERENCE_DIR, toRelPath } from "@intentic/workspace-ignore";
import { stateRelPath } from "../../state-paths.js";
import { siblingModule, workerCalls } from "@intentic/base/worker-calls";

// Live file-change push: the agent edits /work out-of-band, so nothing else tells the browser its view is stale. One
// watcher on the workspace root batches changed paths and forwards them over /events, debounced into one frame per
// burst.

// The daemon's own machine state under .intentic/; watching it is a feedback loop, not a change feed.
// - cache/ (SQLite WALs) rewrites continuously during a rebuild's re-parse or re-embed
// - sessions, provider homes, connector runtime, agent scratch and the pnpm store are all machine-written roots
// Manifests (capabilities, automations, settings, environment, approvals, drafts) stay watched, since that's how
// another member's write reaches this browser; spelled via stateRelPath so a renamed store breaks this list at compile
// time.
const DAEMON_STATE_PATHS = [
    stateRelPath(".intentic/local/cache/"),
    stateRelPath(".intentic/secrets/auth/"),
    stateRelPath(".intentic/records/sessions/claude/"),
    stateRelPath(".intentic/local/runtime/"),
    stateRelPath(".intentic/local/tmp/"),
    stateRelPath(".intentic/local/trash/"),
    stateRelPath(".intentic/local/.pnpm-store/"),
    stateRelPath(".intentic/local/apps/"),
];
const isDaemonStatePath = (relPath: string): boolean => {
    const segments = relPath.split(/[\\/]/);
    const index = segments.indexOf(STATE_DIR);
    const path = segments.slice(index).join("/");
    return index !== -1 && DAEMON_STATE_PATHS.some((root) => path === root || path.startsWith(`${root}/`));
};

// One rule declares both the folders it prunes from the native watcher's descent and a predicate (the real authority; a
// wrong folder only costs descent, never a wrong answer), so they can't drift. Depth is part of each rule: the
// reference shelf is root-only, everything else matches any depth.
interface WatchIgnoreRule {
    // Folders, forward-slash, each covering itself and everything beneath it.
    readonly dirs: readonly string[];
    readonly rootOnly?: true;
    readonly matches: (relPath: string) => boolean;
}

const WATCH_IGNORE_RULES: readonly WatchIgnoreRule[] = [
    // Same dirs the tree grays and lazy-loads, read off the shared list rather than restated.
    { dirs: [...IGNORED_DIRS], matches: (relPath) => relPath.split(/[\\/]/).some((segment) => IGNORED_DIRS.has(segment)) },
    // A connected browser's profile churns constantly (Chromium rewrites Cookies etc.).
    { dirs: [stateRelPath(".intentic/local/browser/")], matches: isBrowserProfilePath },
    // Agent worktrees are whole checkouts edited at full speed; sibling .claude config still pushes.
    { dirs: [".claude/worktrees"], matches: isAgentWorktreePath },
    // A reference clone into the shelf writes thousands of files in one burst.
    { dirs: [REFERENCE_DIR], rootOnly: true, matches: isReferencePath },
    { dirs: DAEMON_STATE_PATHS, matches: isDaemonStatePath },
];

// Root-relative form, for the watcher callback that already paid for the conversion.
const isWatchIgnoredRel = (relPath: string): boolean => WATCH_IGNORE_RULES.some((rule) => rule.matches(relPath));

export const isWatchIgnored = (root: string, abs: string): boolean => isWatchIgnoredRel(toRelPath(root, abs));

// Every rule's folders as the ONE pattern the native watcher tests each path against. It tries every pattern it was given
// on every entry it lists while arming (a std::regex_match each), and until it is armed no tree is answered
// (workspace-watch-worker.ts): as two globs a folder, 54 of them, arming on this workspace took 74 s of CPU, and the first
// GET /workspace/tree after a boot waited 22 to 75 s for it; as one alternation, the same 15,572 folders watched, 1 s
// (2026-12-26).
export const watchIgnorePattern = (): RegExp => {
    const under = (dirs: readonly string[]): string => `(?:${dirs.map(escapeRegExp).join("|")})(?:/|$)`;
    const anywhere = WATCH_IGNORE_RULES.filter((rule) => rule.rootOnly !== true).flatMap((rule) => rule.dirs);
    const atRoot = WATCH_IGNORE_RULES.filter((rule) => rule.rootOnly === true).flatMap((rule) => rule.dirs);
    return new RegExp(`(?:^|/)${under(anywhere)}|^${under(atRoot)}`);
};

// Fires 250ms after the window's first change, not reset per event, bounding latency under continuous edits.
export const DEBOUNCE_MS = 250;
// Past this many files, an empty batch ("just refetch the tree") replaces a giant, not-worth-it path list.
export const MAX_PATHS = 200;

// The coalescing rule apart from the watcher: paths accumulate into a set (deduping repeats) and flush as one batch
// when the window closes. Separate factory so a test can drive it on its own timers, instead of measuring real
// filesystem timing.
export const createPathBatcher = (emit: (paths: string[]) => void): Coalescer<string> =>
    // A Coalescer, not a Delayer: the window opens on the first path, so continuous edits still flush every ~250ms.
    new Coalescer<string>(DEBOUNCE_MS, (batch) => {
        // A file touched twice inside one window is announced once.
        const paths = new Set(batch);
        emit(paths.size > MAX_PATHS ? [] : [...paths]);
    });

export interface WorkspaceWatch {
    subscribe(listener: (paths: string[]) => void): () => void;
    close(): Promise<void>;
}

// A watch whose own handle is armed once `ready` settles: a change made after it is one the watch sees.
interface ArmedWorkspaceWatch extends WorkspaceWatch {
    readonly ready: Promise<void>;
}

// What the thread answers: the resident tree's view, readiness, or completion of native watcher cleanup.
export type WatchAsk =
    | { readonly kind: "view" }
    | { readonly kind: "ready" }
    | { readonly kind: "close" }
    // The daemon's own write, re-listed now rather than when the watcher's batch for it comes round.
    | { readonly kind: "written"; readonly paths: readonly string[] };

// What the watch's thread says unasked: a batch of changed paths, what that batch moved in the tree, or a failure.
export type WatchNews =
    | { readonly kind: "paths"; readonly paths: string[] }
    | { readonly kind: "tree"; readonly delta: WorkspaceTreeDelta }
    | { readonly kind: "error"; readonly message: string };

// The watcher in a thread of its own, holding the shared tree beside it (files/resident-tree.ts): a crash lands there,
// not on the daemon, and every batch is re-listed off the daemon's loop.
interface IsolatedWorkspaceWatch extends WorkspaceWatch {
    // The tree as it stands after every batch that arrived before the ask.
    readonly view: () => Promise<WorkspaceTree>;
    // Settles once the tree has re-listed these root-relative paths and announced what moved.
    readonly written: (paths: readonly string[]) => Promise<void>;
    readonly subscribeTree: (listener: (delta: WorkspaceTreeDelta) => void) => () => void;
}

const createIsolatedWorkspaceWatch = (root: string, logger: Logger): IsolatedWorkspaceWatch => {
    const listeners = new Set<(paths: string[]) => void>();
    const treeListeners = new Set<(delta: WorkspaceTreeDelta) => void>();
    let closing: Promise<void> | undefined;
    const calls = workerCalls<WatchAsk, WatchNews>(siblingModule(import.meta, "workspace-watch-worker"), { root }, (news) => {
        switch (news.kind) {
            case "error":
                logger.warn({ err: new Error(news.message) }, "workspace watcher error");
                return;
            case "paths":
                for (const listener of listeners) {
                    listener(news.paths);
                }
                return;
            case "tree":
                for (const listener of treeListeners) {
                    listener(news.delta);
                }
        }
    });
    // The first ask spawns the thread, whose watcher starts watching at once; no reader waits for this one.
    calls.call({ kind: "ready" }).catch((err: unknown) => logger.warn({ err }, "workspace watcher failed to list the tree"));
    return {
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        subscribeTree(listener) {
            treeListeners.add(listener);
            return () => treeListeners.delete(listener);
        },
        view: () => calls.call<WorkspaceTree>({ kind: "view" }),
        written: (paths) => calls.call<void>({ kind: "written", paths }),
        // Native callbacks must be released in their owning thread before that thread is terminated.
        close: () => (closing ??= calls.call<void>({ kind: "close" }).finally(() => calls.close())),
    };
};

export const createWorkspaceWatch = (root: string, logger?: Logger): ArmedWorkspaceWatch => {
    // @parcel/watcher refuses a symlink root; resolved only for the backend, paths stay relative to the given root.
    // allow(daemon-sync-io): once, on the watcher's own thread as it starts (workspace-watch-worker.ts); the daemon's loop never waits for it
    const watchedRoot = realpathSync(root);
    const listeners = new Set<(paths: string[]) => void>();
    const batcher = createPathBatcher((paths) => {
        for (const listener of listeners) {
            listener(paths);
        }
    });

    // One native handle for the whole tree; close() must await the async subscribe first, or a fast close leaks it.
    let subscription: AsyncSubscription | undefined;
    let closed = false;
    const started = subscribe(
        watchedRoot,
        (err, events) => {
            // Degrades rather than throws on a hiccup; logged, since a dead watcher otherwise fails silently.
            if (err) {
                logger?.warn({ err }, "workspace watcher error");
                return;
            }
            for (const event of events) {
                const relPath = toRelPath(watchedRoot, event.path);
                if (!isWatchIgnoredRel(relPath)) {
                    batcher.add(relPath);
                }
            }
        },
        { ignore: [watchIgnorePattern()] },
    )
        .then(async (sub) => {
            // If close() wins the race while still arming, it tears the subscription down; unsubscribe runs exactly
            // once.
            if (closed) {
                await sub.unsubscribe();
                return;
            }
            subscription = sub;
        })
        .catch((err: unknown) => logger?.warn({ err }, "workspace watcher failed to start"));

    return {
        ready: started,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        close: async () => {
            closed = true;
            await started;
            const sub = subscription;
            subscription = undefined;
            await sub?.unsubscribe();
            // Drops the last window's accumulation; a closed watcher must not announce into an already-gone temp root.
            batcher.dispose();
        },
    };
};

// Boot-time singleton the /events handler subscribes to, kept a plain factory so tests can drive their own. Subscribers
// register into a set that outlives the start, so one taken before the watcher spins up still gets fanned out to.
const subscribers = new Set<(paths: string[]) => void>();
const treeSubscribers = new Set<(delta: WorkspaceTreeDelta) => void>();
let instance: { readonly root: string; readonly watch: IsolatedWorkspaceWatch } | undefined;
// The stop settles once the native watcher and its thread are both gone.
export const startWorkspaceWatch = (root: string, logger: Logger): (() => Promise<void>) => {
    if (instance === undefined) {
        instance = { root, watch: createIsolatedWorkspaceWatch(root, logger) };
        instance.watch.subscribe((paths) => {
            for (const listener of subscribers) {
                listener(paths);
            }
        });
        instance.watch.subscribeTree((delta) => {
            for (const listener of treeSubscribers) {
                listener(delta);
            }
        });
    }
    const started = instance;
    return async () => {
        if (instance === started) {
            instance = undefined;
        }
        await started.watch.close();
    };
};

// The watched root's tree, held in memory; undefined for any other root, and before the watcher has started, when the
// only answer is a walk.
export const residentWorkspaceTree = (root: string): Promise<WorkspaceTree> | undefined =>
    instance !== undefined && instance.root === root ? instance.watch.view() : undefined;

// Writes the daemon itself just made, as absolute paths. The watcher would report them too, but only once its batch
// window closes (DEBOUNCE_MS) and every batch ahead of it is re-listed; told here, the resident tree re-lists them at
// once, so the delta for a paste is on its way while the paste is still being answered. Re-listing what is already
// listed moves nothing, so the watcher's own batch for the same write announces no second delta. A path outside the
// watched root (a conversation's checkout) has no resident tree to tell.
export const residentTreeWritten = (absPaths: readonly string[]): Promise<void> => {
    const watched = instance;
    if (watched === undefined) {
        return Promise.resolve();
    }
    const named = absPaths.map((path) => insideRel(watched.root, path)).filter((path): path is string => path !== undefined && path !== "");
    return named.length === 0 ? Promise.resolve() : watched.watch.written(named);
};

// What moved in the watched root's tree, once the resident tree has re-listed each batch.
export const subscribeTreeChanges = (listener: (delta: WorkspaceTreeDelta) => void): (() => void) => {
    treeSubscribers.add(listener);
    return () => treeSubscribers.delete(listener);
};
export const subscribeWorkspaceChanges = (listener: (paths: string[]) => void): (() => void) => {
    subscribers.add(listener);
    return () => subscribers.delete(listener);
};

// The daemon having written the tree where nothing was watching: IGNORED_DIRS (`dist/`, …) is pruned above, so a repo
// that tracks what a build writes there changes with no batch to carry it. Carries no paths, because nobody saw which.
// Its own subscriber set, not the watched one: this exists for browsers, while the daemon's own reconcilers read an
// unnamed batch as "a manifest may have moved" and must not be told that by a check that only rebuilt.
const announcers = new Set<() => void>();
export const subscribeUnwatchedWrites = (listener: () => void): (() => void) => {
    announcers.add(listener);
    return () => announcers.delete(listener);
};
export const announceUnwatchedWrite = (): void => {
    for (const listener of announcers) {
        listener();
    }
};
