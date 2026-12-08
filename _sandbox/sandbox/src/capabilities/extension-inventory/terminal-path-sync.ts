import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Delayer, serialLock } from "@intentic/base/async";
import { writeFileAtomic } from "@intentic/base/fs";
import type { Logger } from "pino";
import { TERMINAL_PATH_FILE } from "../../terminal/tmux-server.js";
import { onContributionsInvalidated } from "../contributions.js";
import { type ExtensionHost, extensionBinDirsOf } from "./installed-extensions.js";

// An install, a toggle, a removal or an approval invalidates the inventory several times over (the store's write, the
// backend's restart, the watch on the folder); one read after the burst is enough.
const SYNC_DEBOUNCE_MS = 250;

// The file's body: each dir followed by its separator, so the line reading it (terminal/tmux-server.ts withTerminalPath)
// puts it in front of PATH as it stands, and an empty body leaves PATH as it was. A dir PATH cannot hold (a colon or a
// line break in its name) or a relative one, which would resolve against wherever the shell stands, is left out.
export const terminalPathBody = (dirs: readonly string[]): string =>
    dirs
        .filter((dir) => dir.startsWith("/") && !/[:\n]/u.test(dir))
        .map((dir) => `${dir}:`)
        .join("");

const writeTerminalPath = async (file: string, body: string): Promise<void> => {
    await mkdir(dirname(file), { recursive: true, mode: 0o755 });
    await writeFileAtomic(file, body, 0o644);
};

/**
 * Keeps the file a person's new shell puts in front of its PATH (terminal/tmux-server.ts TERMINAL_PATH_FILE) in step with
 * the enabled extensions' bin dirs: written now, and again after every move of the inventory, only when what it holds
 * changed. The container's daemon only, as it owns the tmux server whose line reads the file. Returns the stop.
 */
export const startTerminalPathSync = (
    host: ExtensionHost,
    logger: Pick<Logger, "warn">,
    options: { readonly file?: string; readonly debounceMs?: number } = {},
): (() => void) => {
    const file = options.file ?? TERMINAL_PATH_FILE;
    let written: string | undefined;
    const lock = serialLock();
    const sync = (): Promise<void> =>
        lock(async () => {
            const body = terminalPathBody(await extensionBinDirsOf(host));
            if (body !== written) {
                await writeTerminalPath(file, body);
                written = body;
            }
        }).catch((err) => {
            // The next move of the inventory tries again; meanwhile new shells start with what the file last held.
            logger.warn({ err, file }, "terminal path: the extensions' bin dirs could not be written for new terminals");
        });
    const delay = new Delayer<void>(options.debounceMs ?? SYNC_DEBOUNCE_MS, { unref: true });
    void sync();
    const unsubscribe = onContributionsInvalidated(() => void delay.trigger(sync));
    return () => {
        unsubscribe();
        delay.dispose();
    };
};
