import { watch } from "node:fs";
import { basename, dirname } from "node:path";

/* Waiting for a server this daemon started to come up (castd, the sound server, a desktop's buses, a browser's debugging
   port), by what says it may have: its socket or file appearing in a folder, a property landing on a display, its
   process exiting. Each such event asks `check` again; nothing asks on a clock. */

/**
 * Calls `changed` each time the entry `path` names in its folder is made, replaced, removed or has its mode changed (an
 * inotify watch of the folder, filtered to that name). Answers how to stop; a stop that does nothing when the folder
 * cannot be watched, which leaves the caller's own deadline to answer.
 */
export const watchEntry = (path: string, changed: () => void): (() => void) => {
    const name = basename(path);
    try {
        const watcher = watch(dirname(path), (_event, entry) => {
            // No name is a change inotify could not say the name of: it may be this one.
            if (entry === null || entry === name) {
                changed();
            }
        });
        // The folder going away ends the watch; the deadline's last look says what follows.
        watcher.on("error", () => watcher.close());
        watcher.unref();
        return () => watcher.close();
    } catch {
        // allow(silent-catch): a folder that cannot be watched leaves the deadline's last look to answer.
        return () => undefined;
    }
};

export interface ReadyWait {
    // Whether the server is up now. A throw is a no.
    readonly check: () => Promise<boolean>;
    // Hooks up what makes a fresh check worth asking, each calling `changed`; answers how to unhook it.
    readonly watch: (changed: () => void) => () => void;
    // Settling, ends the wait as a no at once: the process that was to answer has exited.
    readonly gone?: Promise<unknown> | undefined;
    readonly timeoutMs: number;
}

/**
 * True at the first check that passes: one at once, then one after each event the watch hears (one at a time, and one
 * more for an event that came during a check). False once `gone` settles, or once the deadline's last check fails too.
 */
export const untilReady = ({ check, watch: hook, gone, timeoutMs }: ReadyWait): Promise<boolean> =>
    new Promise((resolve) => {
        let done = false;
        let running = false;
        let again = false;
        let unhook = (): void => undefined;
        // allow(silent-catch): a check that threw is a server not up yet; the next event or the deadline asks again.
        const asked = (): Promise<boolean> => check().catch(() => false);
        const finish = (up: boolean): void => {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(deadline);
            unhook();
            resolve(up);
        };
        const ask = async (): Promise<void> => {
            if (done) {
                return;
            }
            if (running) {
                again = true;
                return;
            }
            running = true;
            try {
                // Checks back to back only while events keep coming in during them; idle, it waits for the next event.
                for (;;) {
                    again = false;
                    if (await asked()) {
                        finish(true);
                        return;
                    }
                    if (!again || done) {
                        return;
                    }
                }
            } finally {
                running = false;
            }
        };
        // The last look, past every event: a server that came up without a word still counts.
        const deadline = setTimeout(() => void asked().then(finish), timeoutMs);
        unhook = hook(() => void ask());
        void gone?.then(
            () => finish(false),
            () => finish(false),
        );
        void ask();
    });

/**
 * A trigger for `run` that runs it at once, or, while a run is under way, once more after it: however many events come
 * in a burst, at most one run waits behind the one going. What each event answers with (a re-measure, a re-read) then
 * always sees the last of them.
 */
export const rerunner = (run: () => Promise<void>): (() => void) => {
    let running = false;
    let again = false;
    const go = async (): Promise<void> => {
        running = true;
        try {
            // Runs back to back only while events keep coming in during them.
            for (;;) {
                again = false;
                // allow(silent-catch): a run that failed is the next event's to redo; nobody awaits a trigger.
                await run().catch(() => undefined);
                if (!again) {
                    return;
                }
            }
        } finally {
            running = false;
        }
    };
    return () => {
        if (running) {
            again = true;
            return;
        }
        void go();
    };
};
