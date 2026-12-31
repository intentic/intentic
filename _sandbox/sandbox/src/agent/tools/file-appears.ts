import { watch } from "node:fs";
import { basename, dirname } from "node:path";
import { pollUntil, sleep } from "@intentic/base/async";
import { pathExists } from "@intentic/base/fs";

// inotify is per inode, so a write from a turn's own mount namespace still reaches a daemon watching the same /tmp.

/**
 * Calls `onAppear` once `path` exists (after one look if it already does), off its parent directory's watch; returns the stop,
 * or undefined when the directory cannot be watched and the caller's own clock is the only way to notice.
 */
export const whenFileAppears = (path: string, onAppear: () => void): (() => void) | undefined => {
    const name = basename(path);
    let done = false;
    let stop: () => void = () => undefined;
    const look = async (): Promise<void> => {
        if (!(await pathExists(path)) || done) {
            return;
        }
        done = true;
        stop();
        onAppear();
    };
    try {
        const watcher = watch(dirname(path), (_event, changed) => {
            if (changed === name) {
                void look();
            }
        });
        // The directory going away (the tmp sweep) ends the watch; the caller's floor notices what follows.
        watcher.on("error", () => watcher.close());
        watcher.unref();
        stop = () => watcher.close();
    } catch {
        return undefined;
    }
    // Checked after the watch is up, so a file landing between the two is caught by one or the other.
    void look();
    return () => {
        done = true;
        stop();
    };
};

/**
 * Calls `onWrite` each time `path` is made, written or replaced, off its parent directory's watch (a rename over it, as
 * a log rotation does, is heard as well as an append); returns the stop, or undefined when the directory cannot be
 * watched and the caller's own clock is the only way to notice.
 */
export const whenFileWritten = (path: string, onWrite: () => void): (() => void) | undefined => {
    const name = basename(path);
    try {
        const watcher = watch(dirname(path), { persistent: false }, (_event, changed) => {
            // A platform that names no file says only that something in the directory moved; read on to see.
            if (changed === name || changed === null) {
                onWrite();
            }
        });
        // The directory going away (the tmp sweep) ends the watch; what reads the file has its own ending.
        watcher.on("error", () => watcher.close());
        return () => watcher.close();
    } catch {
        // a directory inotify refuses answers undefined, which tells the caller to keep its own clock.
        return undefined;
    }
};

/**
 * Resolves once `path` exists or `ms` pass, woken by the watch above rather than a poll (2026-10-20); the 50 ms poll is
 * left only for a directory that cannot be watched.
 */
export const untilFileAppears = async (path: string, ms: number): Promise<void> => {
    const appeared = new AbortController();
    const unwatch = whenFileAppears(path, () => appeared.abort());
    if (unwatch === undefined) {
        // allow(product-polling): inotify refused the directory (its watches spent, or a filesystem without them), so no event can say the file appeared; bounded by `ms`.
        await pollUntil(() => pathExists(path), { intervalMs: 50, timeoutMs: ms, wait: (wait) => sleep(wait, { unref: true }) });
        return;
    }
    await sleep(ms, { signal: appeared.signal, unref: true });
    unwatch();
};
