import { createHash } from "node:crypto";
import { holdersOf, readOpenFiles } from "../../../app-state/open-files.js";
import type { AppStateRootSpec } from "../../../app-state/app-state-roots.js";
import { walkRoot } from "../../../app-state/app-state-tree.js";
import { skippedAnywhere } from "../../../app-state/state-leavings.js";
import type { CopyListing } from "../../kind.js";

// WHAT OF AN APP'S OR A BROWSER'S FOLDERS TRAVELS, and how two sides' folders are compared.

// Beside the caches no snapshot takes: what is written again by itself, and only costs a copy its time.
const BEHIND: ReadonlySet<string> = new Set([
    // Chromium's and Electron's.
    "blob_storage",
    "Cache_Data",
    "CachedData",
    "CachedExtensionVSIXs",
    "CachedProfilesData",
    "VideoDecodeStats",
    "Crash Reports",
    // Firefox's and Thunderbird's.
    "cache2",
    "startupCache",
    "shader-cache",
    "crashes",
    "minidumps",
    "saved-telemetry-pings",
]);

// Which process has it open, on the machine it was copied from.
const LOCKS: ReadonlySet<string> = new Set(["DevToolsActivePort", "lockfile", ".parentlock", "parent.lock"]);

/** Whether a path in a folder of the home stays behind; `fetched` are those one app downloads again by itself. */
export const leftBehind = (home: string, path: string, isDirectory: boolean, fetched?: RegExp): boolean => {
    const parts = path.split("/");
    const name = parts.at(-1) ?? "";
    if (skippedAnywhere(name, isDirectory) || fetched?.test(path) === true) {
        return true;
    }
    if (!isDirectory) {
        // Firefox's and Thunderbird's lock is a link of this name in a profile.
        return LOCKS.has(name) || (name === "lock" && (home === "mozilla" || home === "thunderbird"));
    }
    return (
        BEHIND.has(name) ||
        // What an app wrote about its own runs, `~/.config/<app>/logs`. Deeper, or elsewhere, a folder of that name can be
        // a person's: Pidgin keeps conversations in one.
        (home === "config" && parts.length === 2 && name === "logs") ||
        // Flatpak's `<app>/cache`.
        (home === "flatpak" && parts.length === 2 && name === "cache")
    );
};

const under =
    (paths: readonly string[]) =>
    (open: string): boolean =>
        paths.some((path) => open === path || open.startsWith(`${path}/`));

/** Whether any process here has something open at or under one of these paths. */
export const inUse = async (paths: readonly string[]): Promise<boolean> =>
    paths.length > 0 && holdersOf(await readOpenFiles(), under(paths)).length > 0;

/** The programs with a file open there. One that only stands in the folder, as a terminal does, is not one of them. */
export const programsIn = async (paths: readonly string[]): Promise<number[]> =>
    (await readOpenFiles()).filter(({ paths: open, cwd }) => open.some((path) => path !== cwd && under(paths)(path))).map(({ pid }) => pid);

/** Size, age and a digest of what would travel, off a walk: by names, sizes and times, never by reading a file. */
export const measured = async (
    roots: readonly AppStateRootSpec[],
    fingerprint: CopyListing["fingerprint"],
    ...about: string[]
): Promise<{ readonly bytes: number; readonly changedAt: number; readonly fingerprint: string }> => {
    const digest = createHash("sha256");
    let bytes = 0;
    let changedAt = 0;
    for (const root of roots) {
        const entries = await walkRoot(root);
        for (const { path, kind, size, mtimeMs, target } of entries.toSorted((a, b) => (a.path < b.path ? -1 : 1))) {
            digest.update(JSON.stringify([root.id, path, kind, size, kind === "file" ? mtimeMs : 0, target ?? ""]));
            bytes += size;
            changedAt = kind === "file" ? Math.max(changedAt, mtimeMs) : changedAt;
        }
    }
    return { bytes, changedAt, fingerprint: fingerprint(...about, digest.digest("hex")) };
};
