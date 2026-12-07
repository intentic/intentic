import { watch } from "node:fs";
import { basename, dirname } from "node:path";

// A file or folder the session helper waits on, watched rather than read again on a timer: the service's door file
// (helper.ts) and logind's state folders (desktop-linux.ts). Each is watched through the folder holding it, so a file
// replaced by renaming a new one over it (writeFileAtomic) is seen as well as one written in place. Where that folder
// cannot be watched, the nearest one above it that can is: on Linux the door's folder lets the user through but not
// list it (an ACL of --x, unit-linux.ts), so the folder above it is watched for that folder's own entry, which the
// service's last step in publishing a door changes (its ACL, service-run-linux.ts). A change there tries the deeper
// folder again, so a folder that comes into being (a service started after the helper) is followed down to.

/** What fs.watch gives: closed with `close`, reporting a failure as `error`. */
export interface FolderWatcher {
    readonly close: () => void;
    readonly on: (event: "error", listener: (error: Error) => void) => void;
}

/** Watches the folder `dir` for changes to its entries, naming the entry where the platform says; throws where it cannot. */
export type WatchFolder = (dir: string, listener: (name: string | null) => void) => FolderWatcher;

export const watchFolder: WatchFolder = (dir, listener) =>
    // Not persistent: what the helper waits on never keeps its process alive by itself.
    watch(dir, { persistent: false }, (_event, name) => listener(name === null ? null : String(name)));

export interface PathWatch {
    // Whether anything on the way to the path is watched: false where nothing could be (no folder above it could be
    // listed), when the caller is left to its own timer.
    readonly watching: boolean;
    readonly close: () => void;
}

/**
 * Calls `changed` whenever `path` may have changed: written, replaced, removed or its access changed, or, with `within`,
 * anything in the folder `path` changed. Where `path`'s folder cannot be watched (absent or unreadable), a change to the
 * entry leading to it in the nearest folder above that can be watched counts instead.
 */
export const watchPath = (path: string, changed: () => void, { within = false, folder = watchFolder }: { readonly within?: boolean; readonly folder?: WatchFolder } = {}): PathWatch => {
    const home = within ? path : dirname(path);
    let closed = false;
    let current: FolderWatcher | undefined;
    let watching = false;
    const arm = (): void => {
        current?.close();
        current = undefined;
        watching = false;
        if (closed) {
            return;
        }
        // `entry` is the one name in `dir` that leads to `path`; undefined takes every change in `dir` (`within`).
        let dir = home;
        let entry: string | undefined = within ? undefined : basename(path);
        for (;;) {
            const at = dir;
            const leading = entry;
            try {
                const watcher = folder(at, (name) => {
                    if (leading !== undefined && name !== null && name !== leading && name !== basename(at)) {
                        return;
                    }
                    changed();
                    // Watching a folder above `path`'s, or `at` itself was removed or replaced: the way down may be
                    // different now, so it is looked for again.
                    if (at !== home || name === basename(at)) {
                        arm();
                    }
                });
                watcher.on("error", () => {
                    if (current === watcher) {
                        arm();
                    }
                });
                current = watcher;
                watching = true;
                return;
            } catch {
                // allow(silent-catch): a folder that is absent or cannot be listed is passed for the one above it
                const up = dirname(at);
                if (up === at) {
                    return;
                }
                entry = basename(at);
                dir = up;
            }
        }
    };
    arm();
    return {
        get watching() {
            return watching;
        },
        close: () => {
            closed = true;
            current?.close();
            current = undefined;
            watching = false;
        },
    };
};
