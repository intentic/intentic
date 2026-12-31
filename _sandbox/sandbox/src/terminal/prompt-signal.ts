import { type FSWatcher, watch } from "node:fs";
import { mkdir } from "node:fs/promises";

// A shell reaching a prompt again is the one transition tmux never announces; our .zshrc's preexec/precmd hooks touch
// one tmpfs file, as an interactive bash's PROMPT_COMMAND and PS0 do (the image's /etc/bash.bashrc), and this watcher
// turns that into the same `terminals` frame a spawn or kill publishes. The sampler still covers everything else (agent
// sessions, whose runner is a non-interactive bash, dev servers, killed panes) that only changes when polled.

// Watched as a directory: inotify follows an inode, so a replaced file would silently stop the feed.
export const PROMPT_SIGNAL_DIR = "/run/intentic/shell";

/** Calls `onSignal` whenever a shell reaches or leaves a prompt; returns the unsubscribe. */
export const watchPromptSignals = (onSignal: () => void, dir: string = PROMPT_SIGNAL_DIR): (() => void) => {
    let watcher: FSWatcher | undefined;
    let stopped = false;
    const start = (): void => {
        const watching = watch(dir, () => onSignal());
        watcher = watching;
        // Closed on its own error, since an unhandled 'error' event on an EventEmitter crashes the process.
        watching.on("error", () => watching.close());
        watching.unref();
    };
    try {
        start();
    } catch {
        // Not there yet, as on a fresh container: made first, unless it was let go of meanwhile. One that cannot be made
        // or watched leaves the sampler.
        void mkdir(dir, { recursive: true, mode: 0o700 })
            .then(() => (stopped ? undefined : start()))
            .catch(() => undefined);
    }
    return () => {
        stopped = true;
        watcher?.close();
    };
};
