import { watch } from "node:fs";

/* A FILE REPLACED IN PLACE, HEARD BY NAME (2026-12-07). The daemon's documents and the host's markers are written whole
   beside the file and renamed over it (writeFileAtomic; ic's `cat > X.tmp && mv X.tmp X` through docker exec), so a
   watch on the directory hears each by its own name, the rename included, and a reader that used to read the file on a
   timer can read it when it changes instead. One watch per directory asked for, non-recursive, never holding the
   process open. */

/**
 * Calls `changed` whenever one of `names` in `dir` is written, renamed into place or removed, with that name, or undefined
 * when the platform did not say which; answers the stop, or undefined when `dir` cannot be watched, which the caller
 * answers by reading on its timer as before.
 */
export const watchFileChanges = (dir: string, names: ReadonlySet<string>, changed: (name: string | undefined) => void): (() => void) | undefined => {
    try {
        const watcher = watch(dir, { persistent: false }, (_event, name) => {
            // A name the platform did not report could be any of them.
            if (name === null) {
                changed(undefined);
            } else if (names.has(name)) {
                changed(name);
            }
        });
        // allow(silent-catch): a watch that dies later only leaves the reader to what else tells it
        watcher.on("error", () => undefined);
        return () => watcher.close();
    } catch {
        // allow(silent-catch): undefined says so, and the caller keeps its timer
        return undefined;
    }
};
