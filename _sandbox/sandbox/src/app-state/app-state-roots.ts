import { statePath } from "../state-paths.js";
import { HOME_FOLDERS, homePath } from "./homes/home-folders.js";
import { skippedAnywhere } from "./state-leavings.js";

/* WHAT APP STATE IS (2026-12-07). The state of the apps a person uses in the sandbox that no image rebuild brings back:
 * browser profiles, app settings and app data. A snapshot takes each root below, without the caches inside it, which an
 * app rebuilds and which were most of the browser root measured here (2.0 GB in 54k files, of which 43 MB in 1.7k kept).
 *
 * - `browser`: every Chromium profile under `.intentic/local/browser/` on the workspace volume: the accounts' profiles,
 *   the owner's own (`_own`) and the on-screen browsers (`_on-screen-<browser>`). A folder is a profile when Chromium
 *   wrote its `Local State` there, so a new profile is taken wherever it is named, and the daemon's own stores beside
 *   them (`_history`, `_bookmarks`, passkeys, recordings, downloads) are not: they change under the daemon's own rules.
 * - every folder of the home where apps keep theirs (homes/home-folders.ts): `config`, `data` and `flatpak` for
 *   `~/.config`, `~/.local/share` and `~/.var/app`, and one for each app with a folder of its own. They live on the
 *   history volume, so a snapshot is a way back, not what carries them over an update. Left out: what the image's tools
 *   and the environment install there.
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
    // Anything else left out, with what is in it, by its path under the root: what a copy of one app takes (copies/kinds/).
    readonly skip?: (path: string, isDirectory: boolean) => boolean;
}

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

export const appStateRoots = ({ workspaceRoot, home }: { readonly workspaceRoot: string; readonly home: string }): readonly AppStateRootSpec[] => [
    {
        id: "browser",
        path: statePath(workspaceRoot, ".intentic/local/browser/"),
        about: "Chromium profiles: the accounts', the owner's own and the on-screen browsers'",
        onlyDirsHolding: "Local State",
    },
    ...HOME_FOLDERS.map((folder): AppStateRootSpec => ({
        id: folder.id,
        path: homePath(home, folder),
        about: folder.about,
        ...(folder.programs.length === 0 ? {} : { skipTop: new Set(folder.programs) }),
        ...(folder.id === "flatpak" ? { skipSecond: new Set(["cache"]) } : {}),
    })),
];
