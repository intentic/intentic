import { readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Where this user's lsp caches live: one place for every checkout on the machine. */
export const cacheRoot = (): string => join(process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache"), "intentic-lsp");

// Long enough for a project someone comes back to; past it, what is left is a checkout that is gone, a toolchain since
// upgraded, or the copy of a run that was killed.
const KEPT_MS = 14 * 24 * 60 * 60_000;

/** Removes what in `dir` nothing has written for two weeks. */
export const dropStale = (dir: string, now = Date.now()): void => {
    try {
        for (const name of readdirSync(dir)) {
            const path = join(dir, name);
            if (now - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? now) > KEPT_MS) {
                rmSync(path, { recursive: true, force: true });
            }
        }
    } catch {
        // no such cache yet, or not this user's to clear
    }
};
