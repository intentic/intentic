// WHERE THE DEAD-CODE CHECK KEEPS KNIP'S CACHE: each file's analysis, and the glob listings. Measured 2026-12-25 on this
// repository: 14.2 s with neither, 4.5 s with both, the same findings.
//
// ONE FOR EVERY CHECKOUT (2026-12-25). It was kept per checkout, in its node_modules, and knip holds an entry against its
// file's mtime. A conversation's checkout is new, so its first turn's end always paid the 14 s, and so did the base it was
// compared with. Every conversation's checkout stands at the same path, so what a file said in one is what it says in
// the next as long as its text is the same: knip-preload.mjs has knip hold entries against the content instead, and the
// cache lies in this user's own cache folder. Not the shared temp directory, where anyone could plant answers this would
// trust.
//
// An entry also holds where the file's imports lead and what the enabled plugins made of it, which the manifests, the
// tsconfigs and knip.json decide: all of them are in the folder's name, so a change to one starts a new cache. A base
// snapshot stands at a path of its own, so it never shares one with a checkout: when they did, what the snapshot had not
// parsed read as unused in the checkout (285 files on 2026-12-15).
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// About 90 MB each. The checkouts' path and the base slots' each need one per set of manifests, which a tenth of the
// commits change.
const FOLDERS_KEPT = 12;

/** The files, repo-relative, that decide how knip resolves and reads every other one. */
export const DECIDING = [`*package.json`, `*tsconfig*.json`, `knip.json`, `pnpm-workspace.yaml`];

/** The folder knip's cache lives in for the tree at `root`, `deciding` being its files that DECIDING matches. */
export const knipCacheOf = (root, deciding, cacheHome = process.env.XDG_CACHE_HOME || join(homedir(), `.cache`)) => {
    const hash = createHash(`sha256`).update(root);
    for (const path of deciding.toSorted()) {
        const text = readFileSync(join(root, path));
        hash.update(`\0${path}\0${text.length}\0`).update(text);
    }
    return join(cacheHome, `intentic-knip`, hash.digest(`hex`).slice(0, 16));
};

/** Makes `folder` and marks it used just now; of the folders beside it, those used longest ago go past FOLDERS_KEPT. */
export const useKnipCache = (folder, now = new Date()) => {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    utimesSync(folder, now, now);
    const beside = join(folder, `..`);
    const used = readdirSync(beside).map((name) => ({ path: join(beside, name), at: statSync(join(beside, name), { throwIfNoEntry: false })?.mtimeMs ?? 0 }));
    for (const { path } of used.toSorted((a, b) => b.at - a.at).slice(FOLDERS_KEPT)) {
        rmSync(path, { recursive: true, force: true });
    }
};
