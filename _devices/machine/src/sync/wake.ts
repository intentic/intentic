import { type FSWatcher, watch } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { baseDir } from "../config.js";

// WAKING THE WATCHER AT ONCE (2026-10-21). The resident watcher (mirror.ts) re-reads the pairings every pass and sleeps
// POLL_MS between passes, so a pairing `setup` had just recorded waited up to a whole poll before anything prepared its
// session: seconds on every new sandbox's first copy, which `setup` itself sat out (`syncSessionAppears`). A one-shot
// command now touches this file after it writes a pairing, and the watcher's sleep ends when the file changes. The
// watcher never touches it, so its own writes to sync.json (ports, holds) never wake it; a missed or unwatchable change
// costs what it always did, one poll.
const wakePath = join(baseDir, "mirror.wake");
const WAKE_FILE = "mirror.wake";

// Tells a running watcher to take its next pass now. Best effort: a failed write leaves it to its own poll, and says so.
export const wakeWatcher = async (): Promise<void> => {
    try {
        await writeFile(wakePath, `${Date.now()}\n`);
    } catch {
        // a watcher that was not woken picks the change up at its next pass
    }
};

// One long-lived watcher for a whole watcher generation, instead of registering and closing an OS fs.watch handle on
// baseDir every 5-second poll tick (~17,280 times/day). Also catches a wake arriving mid-tick so the next sleep ends
// immediately instead of missing the event.
export interface WatcherWaker {
    readonly sleepUnlessWoken: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly close: () => void;
}

export const createWatcherWaker = (): WatcherWaker => {
    let pending = false;
    let sleeping: AbortController | undefined;
    let watcher: FSWatcher | undefined;
    try {
        watcher = watch(baseDir, { persistent: false }, (_event, file) => {
            if (file === WAKE_FILE) {
                if (sleeping !== undefined) {
                    sleeping.abort();
                } else {
                    pending = true;
                }
            }
        });
        // A watch that fails later (the folder removed) is no reason to stop sleeping.
        watcher.on("error", () => {
            watcher?.close();
            watcher = undefined;
        });
    } catch {
        // a folder that cannot be watched sleeps the whole poll, as every pass did before.
        watcher = undefined;
    }
    return {
        sleepUnlessWoken: async (ms, signal) => {
            if (signal.aborted) {
                throw signal.reason;
            }
            if (pending) {
                pending = false;
                return;
            }
            const woken = new AbortController();
            sleeping = woken;
            try {
                await sleep(ms, undefined, { signal: AbortSignal.any([signal, woken.signal]) });
            } catch (error) {
                if (signal.aborted || !woken.signal.aborted) {
                    throw error;
                }
            } finally {
                if (sleeping === woken) {
                    sleeping = undefined;
                }
            }
        },
        close: () => {
            watcher?.close();
            watcher = undefined;
        },
    };
};

// Sleeps `ms`, ending early when `wakeWatcher` is called from another process. Rejects as `sleep` does when `signal`
// aborts, so an abandoned watcher stops here as it always has.
export const sleepUnlessWoken = async (ms: number, signal: AbortSignal): Promise<void> => {
    const waker = createWatcherWaker();
    try {
        await waker.sleepUnlessWoken(ms, signal);
    } finally {
        waker.close();
    }
};
