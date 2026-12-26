import { type FSWatcher, watch } from "node:fs";
import { basename, dirname } from "node:path";

// Bun's fs.watch reports nothing for a change that follows one it reported for the same file within about a millisecond
// (1.5.0, measured 2026-12-26: 199 of 200 appends made right behind another, none from 2 ms on; Node drops none). A program
// that prints its last lines in one go would leave the last of them unread, so every event is followed by one more call
// this much later, well past that window.
export const RECHECK_MS = 20;

// Calls `onChange` whenever `path` may have changed, so a reader of a growing log answers when a line lands rather than
// on its next poll (2026-10-20). It watches the file's folder, not the file: a log that does not exist yet (a program
// that has printed nothing, a run that has not opened it) is seen the moment it appears, and a file replaced under the
// same name is still followed. Answers undefined when this folder cannot be watched; the caller's fallback timer
// carries the wait then. The events are only a hint to re-read, never a count of writes: platforms merge and drop them.
export const onFileChange = (path: string, onChange: () => void): (() => void) | undefined => {
    const name = basename(path);
    let watcher: FSWatcher;
    let recheck: NodeJS.Timeout | undefined;
    try {
        watcher = watch(dirname(path), { persistent: false }, (_event, changed) => {
            // Some platforms do not name the file; a re-read the change was not for costs one read.
            if (changed === null || changed === name) {
                clearTimeout(recheck);
                recheck = setTimeout(onChange, RECHECK_MS);
                onChange();
            }
        });
    } catch {
        // an unwatchable folder (missing, a network drive) is the fallback timer's to cover; the caller has one.
        return undefined;
    }
    // A watch that fails later (the folder removed) stops; the fallback timer still re-reads.
    watcher.on("error", () => watcher.close());
    return () => {
        clearTimeout(recheck);
        watcher.close();
    };
};
