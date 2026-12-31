// The PATH shadow report of `environment nix add` (bin/environment-nix.mjs): which commands a switch added are still
// found somewhere earlier on PATH, so that name runs another copy than the profile's.
import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { PROFILE } from "./environment-nix-store.mjs";

export const profileCommands = () => {
    try {
        return readdirSync(join(PROFILE, "bin"));
    } catch {
        // no profile yet has no commands, which is what the empty list says.
        return [];
    }
};

// The commands a switch added that shells and turns still find somewhere else first. Intentic's own dirs and
// /usr/local/bin go before the profile on PATH (src/environment/nix/nix-profile.ts), so a package whose command the image
// also ships there (jq, rg: measured on rog, `environment nix add jq` left `jq` the image's 1.8.2) is installed but is not
// what that name runs. Empty when nothing is shadowed.
// Two things on PATH that name a command shadow nothing, as a shell's lookup passes them by: the heavy wrappers
// (bin/heavy-shims, and the interpreters' beneath it), first on an agent's PATH, which run the first of their name past
// their own directory, so the copy after them is the one that runs; and whatever is not an executable file (a directory:
// /opt/flutter/bin/cache was reported as shadowing the profile's on 2026-12-09, as was the cargo shim).
const DEBIAN_DIRS = new Set(["/usr/sbin", "/usr/bin", "/sbin", "/bin"]);
// As the end of a longer path too: under the folder of the program that runs (src/seams/program-root.ts).
const HEAVY_SHIMS = process.env.INTENTIC_HEAVY_SHIMS_DIR ?? "/opt/sandbox/heavy-shims";
const runnable = (path) => {
    try {
        const stats = statSync(path);
        return stats.isFile() && (stats.mode & 0o111) !== 0;
    } catch {
        // nothing there (or a dangling link) runs nothing, so it shadows nothing.
        return false;
    }
};
export const shadowNote = (before) => {
    const bin = join(PROFILE, "bin");
    const dirs = (process.env.PATH ?? "")
        .split(":")
        .filter((entry) => entry !== "")
        .map((entry) => resolve(entry));
    const cut = dirs.findIndex((entry) => DEBIAN_DIRS.has(entry) || entry === bin);
    const ahead = (cut === -1 ? dirs : dirs.slice(0, cut)).filter((entry) => !`${entry}/`.includes(`${HEAVY_SHIMS}/`));
    const hits = profileCommands()
        .filter((name) => !before.includes(name))
        .flatMap((name) =>
            ahead
                .map((entry) => join(entry, name))
                .filter(runnable)
                .slice(0, 1),
        );
    return hits.length === 0
        ? ""
        : `\nStill found first on PATH: ${hits.join(", ")}. That name runs the image's copy; call the profile's as ${bin}/<name>.`;
};
