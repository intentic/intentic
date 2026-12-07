import { join } from "node:path";
import { statePath } from "../state-paths.js";

/* WHAT APP STATE IS (2026-12-07). The state of the apps a person uses in the sandbox that no image rebuild brings back:
 * browser profiles, app settings and app data. A snapshot takes each root below, without the caches inside it, which an
 * app rebuilds and which were most of the browser root measured here (2.0 GB in 54k files, of which 43 MB in 1.7k kept).
 *
 * - `browser`: every Chromium profile under `.intentic/local/browser/` on the workspace volume: the accounts' profiles,
 *   the owner's own (`_own`) and the on-screen browsers (`_on-screen-<browser>`). A folder is a profile when Chromium
 *   wrote its `Local State` there, so a new profile is taken wherever it is named, and the daemon's own stores beside
 *   them (`_history`, `_bookmarks`, passkeys, recordings, downloads) are not: they change under the daemon's own rules.
 * - `config`, `data`, `flatpak`: `~/.config`, `~/.local/share` and `~/.var/app`, where apps installed with apt or
 *   Flatpak keep theirs. Home is the container's own layer, so these do not survive a recreate (an update, a rebuild);
 *   their snapshots, on the history volume, do. Left out: what the image's agent tools keep there, and Flatpak's
 *   installation, which the environment reinstalls.
 */

export interface AppStateRootSpec {
    readonly id: string;
    readonly path: string;
    readonly about: string;
    // Only folders at the root's top level holding this file are taken; absent, everything is.
    readonly onlyDirsHolding?: string;
    // Names left out at the root's top level, beside the caches left out at any depth.
    readonly skipTop?: ReadonlySet<string>;
    // A folder of this name, one level below the top (Flatpak's `<app>/cache`), is left out.
    readonly skipSecond?: ReadonlySet<string>;
}

// Folders an app rebuilds by itself: Chromium's and Electron's caches, crash dumps, metrics and downloaded models.
const CACHE_DIRS: ReadonlySet<string> = new Set([
    "Cache",
    "Code Cache",
    "GPUCache",
    "GrShaderCache",
    "GraphiteDawnCache",
    "ShaderCache",
    "DawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "GPUPersistentCache",
    "CacheStorage",
    "ScriptCache",
    "component_crx_cache",
    "extensions_crx_cache",
    "Crashpad",
    "Crash Reports",
    "BrowserMetrics",
    "optimization_guide_model_store",
    "OnDeviceHeadSuggestModel",
    "Safe Browsing",
    "screen_ai",
]);

// Files with no state in them: Chromium's single-instance locks (a restored one would name a dead process) and its
// spare metrics file.
const SKIPPED_FILE = /^(Singleton(Lock|Socket|Cookie)|BrowserMetrics-spare\.pma)$/u;

// Whether a name is left out wherever it appears below a root.
export const skippedAnywhere = (name: string, isDir: boolean): boolean => (isDir ? CACHE_DIRS.has(name) : SKIPPED_FILE.test(name));

// Whether a snapshot takes the absolute `path` (a file a process holds open): it lies under a root and no folder on
// the way, nor the name itself, is left out. A top-level folder of the browser root counts whether or not it holds a
// profile yet, so a browser starting one still holds a restore up.
export const takenBy = (specs: readonly AppStateRootSpec[], path: string): boolean =>
    specs.some((spec) => {
        const root = spec.path.replace(/\/$/u, "");
        if (!path.startsWith(`${root}/`)) {
            return false;
        }
        const names = path.slice(root.length + 1).split("/");
        const last = names.length - 1;
        return names.every((name, depth) => {
            const folder = depth < last;
            return !(
                skippedAnywhere(name, true) ||
                (!folder && skippedAnywhere(name, false)) ||
                (depth === 0 && spec.skipTop?.has(name) === true) ||
                (depth === 1 && folder && spec.skipSecond?.has(name) === true) ||
                (depth === 0 && !folder && spec.onlyDirsHolding !== undefined)
            );
        });
    });

// The image's agent tools and toolchains keep their own state under ~/.config and ~/.local/share: it changes every turn
// (which would make every snapshot a fresh copy) and is the agent's, not an app's.
const TOOL_DIRS = ["devin", "opencode", "flutter", "google-chrome-for-testing"];

export const appStateRoots = ({ workspaceRoot, home }: { readonly workspaceRoot: string; readonly home: string }): readonly AppStateRootSpec[] => [
    {
        id: "browser",
        path: statePath(workspaceRoot, ".intentic/local/browser/"),
        about: "Chromium profiles: the accounts', the owner's own and the on-screen browsers'",
        onlyDirsHolding: "Local State",
    },
    { id: "config", path: join(home, ".config"), about: "App settings (~/.config)", skipTop: new Set(TOOL_DIRS) },
    {
        id: "data",
        path: join(home, ".local", "share"),
        about: "App data (~/.local/share)",
        // Flatpak's installation is rebuilt by the environment; the apps' own data is in ~/.var/app.
        skipTop: new Set([...TOOL_DIRS, "flatpak"]),
    },
    { id: "flatpak", path: join(home, ".var", "app"), about: "Flatpak apps' data (~/.var/app)", skipSecond: new Set(["cache"]) },
];
