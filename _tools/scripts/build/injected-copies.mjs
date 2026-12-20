#!/usr/bin/env node
// Keeps pnpm's installed copies of the workspace packages in step with their source: `node
// _tools/scripts/build/injected-copies.mjs [--for <package dir or name>] [--check]`.
//
// WHY COPIES. `injectWorkspacePackages: true` (pnpm-workspace.yaml) installs every workspace dependency as a copy under
// `node_modules/.pnpm/<name>@file+<dir>…/node_modules/<name>`, not as a link to its folder. `pnpm deploy` (without
// `--legacy`), which builds the image's and the platform's production trees, needs it, and a copy resolves its peers
// (vue, typescript) from the dependent that installed it, which is why extension-api has one copy per TypeScript major.
//
// WHY THEY GO STALE. A copy is filled at install and refreshed by pnpm only after a script named in
// `syncInjectedDepsAfterScripts` (`build`). Every dependent reads the copy: a test through its exports' `@intentic/src`
// condition (`./src/…`), a type checker through `types` (`./dist/…d.ts`, or `./src/…` for a package with no dist). An
// edit to the source, a land, a checkout and `tsc -b` all leave it as it was, and a worktree's node_modules overlays
// main's, so a conversation read main's copy as of its last install: on 2026-12-20 extension-api's copy said 2.80.0
// while its source said 2.83.0, surface-guard failed on it, and typechecks counted dozens of errors outside the change.
//
// WHAT THIS DOES. For each workspace package asked about (all of them, or what `--for` reads, its dependencies all the
// way down), each of its copies is brought to what pnpm would pack from the source today (`packedFiles`): a file that
// differs is replaced, a new one added, one the source no longer packs removed. A copy's own `node_modules` and its
// build caches (`.cache`, `.turbo`) are left alone. A file is linked where the copy shares the source's filesystem
// (main's checkout) and copied with the source's times where it does not (a worktree's overlay); either way it lands
// under a temporary name and is renamed over the old one, so a test reading the copy meanwhile never finds it missing.
// An unchanged file costs one `stat` a side, so a run over every package takes under a tenth of a second and a run that
// finds nothing to do writes nothing. `--check` only reports, and exits 1 when a copy is stale.
//
// Run by: emit-declarations.mjs after every build (so `pnpm typecheck`, `pnpm test` and `verify` too), dist-rebuild.mjs
// in main after a land, and `suites` before a package's tests, for what that package reads.
import { copyFileSync, existsSync, globSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { packages, root } from "../../checks/lib/repo.mjs";
import { dependencyClosure } from "./dist-staleness.mjs";

// What npm's packlist never packs, at any depth (npm-packlist's defaults), and what this leaves as installed in a copy.
const NEVER_PACKED = new Set([".git", ".svn", ".hg", "CVS", "node_modules", ".npmrc", ".DS_Store", "npm-debug.log", "package-lock.json", "config.gypi"]);
// Build caches pnpm packed into a copy of a package with no `files` list, which no dependent reads: neither refreshed nor
// removed, so a run never copies a tsbuildinfo or a turbo log.
const CACHES = new Set([".cache", ".turbo"]);
// Packed whatever `files` says (npm-packlist): the manifest, and a readme or licence at the package root.
const ALWAYS_AT_ROOT = /^(?:package\.json|readme(?:\.[^/]*)?|licen[cs]e(?:\.[^/]*)?|copying(?:\.[^/]*)?)$/iu;
const GLOB = /[*?[\]{}]/u;

const skipped = (name) => NEVER_PACKED.has(name) || CACHES.has(name) || name.endsWith(".orig") || /^\..*\.swp$|^\._/u.test(name);

// Every file under `dir` (relative to `base`), skipping what is never packed.
const filesUnder = (base, dir, into) => {
    for (const entry of readdirSync(join(base, dir), { withFileTypes: true })) {
        if (skipped(entry.name)) {
            continue;
        }
        const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
            filesUnder(base, path, into);
        } else if (entry.isFile() || entry.isSymbolicLink()) {
            into.add(path);
        }
    }
    return into;
};

// What one `files` entry (or its negation) names: a path or a glob, a directory standing for everything under it.
const named = (dir, pattern) => {
    const clean = pattern.replace(/^\.?\//u, "").replace(/\/$/u, "");
    const matches = GLOB.test(clean) ? globSync(clean, { cwd: dir }).map((path) => path.split(sep).join("/")) : existsSync(join(dir, clean)) ? [clean] : [];
    const found = new Set();
    for (const path of matches) {
        if (path.split("/").some(skipped)) {
            continue;
        }
        if (statSync(join(dir, path)).isDirectory()) {
            filesUnder(dir, path, found);
        } else {
            found.add(path);
        }
    }
    return found;
};

// The entry points npm packs whatever `files` says: `main` and every `bin`.
// `bin` is one path or a map of them.
const entryPoints = ({ main, bin = {} }) => [...(main === undefined ? [] : [main]), ...(Object(bin) === bin ? Object.values(bin) : [bin])];

/** The files, relative to `dir` and `/`-separated, pnpm packs into a copy of the package at `dir` with manifest `pkg`:
 *  its `files` list with negations and the files npm always adds, or everything when it has none. Build caches and
 *  `node_modules` never. No `.npmignore` is read: no workspace package has one. */
export const packedFiles = (dir, pkg) => {
    if (!Array.isArray(pkg.files)) {
        return filesUnder(dir, "", new Set());
    }
    const packed = new Set();
    for (const pattern of pkg.files.filter((entry) => !entry.startsWith("!"))) {
        for (const path of named(dir, pattern)) {
            packed.add(path);
        }
    }
    for (const pattern of pkg.files.filter((entry) => entry.startsWith("!"))) {
        for (const path of named(dir, pattern.slice(1))) {
            packed.delete(path);
        }
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && ALWAYS_AT_ROOT.test(entry.name)) {
            packed.add(entry.name);
        }
    }
    for (const path of entryPoints(pkg).map((entry) => String(entry).replace(/^\.?\//u, ""))) {
        if (existsSync(join(dir, path)) && statSync(join(dir, path)).isFile()) {
            packed.add(path);
        }
    }
    return packed;
};

// `.pnpm` folder names mangle `/` to `+`; a package resolved with peers carries a `_<peers>` suffix.
const mangle = (segment) => segment.replaceAll("/", "+");

/** The installed copies of one workspace package (`{ name: <dir relative to root>, pkg }`) under `storeDir`. */
export const copiesOf = ({ name, pkg }, storeDir, stored = existsSync(storeDir) ? readdirSync(storeDir) : []) => {
    const prefix = `${mangle(pkg.name)}@file+${mangle(name)}`;
    return stored
        .filter((folder) => folder === prefix || folder.startsWith(`${prefix}_`))
        .map((folder) => join(storeDir, folder, "node_modules", pkg.name))
        .filter((copy) => existsSync(join(copy, "package.json")));
};

// Same inode is the same file; otherwise the same size and modification time, to the millisecond since `utimesSync`
// can't set finer. A copy pnpm wrote at install has its own times, so equal sizes are settled by content once and the
// copy then takes the source's times (unless `check` says touch nothing), so the next run decides it by `stat` alone.
const current = (src, wrote, dst, check) => {
    let held;
    try {
        held = statSync(dst);
    } catch {
        // allow(silent-catch): a file the copy does not hold is not current, which is the answer
        return false;
    }
    if (held.ino === wrote.ino && held.dev === wrote.dev) {
        return true;
    }
    if (held.size !== wrote.size) {
        return false;
    }
    if (Math.round(held.mtimeMs) === Math.round(wrote.mtimeMs)) {
        return true;
    }
    if (!readFileSync(src).equals(readFileSync(dst))) {
        return false;
    }
    if (!check) {
        utimesSync(dst, wrote.atime, wrote.mtime);
    }
    return true;
};

// Puts `src` at `dst` under a temporary name first, then renames it over: a reader sees the old file or the new one.
const place = (src, dst, wrote) => {
    const temporary = `${dst}.injected-${process.pid}`;
    rmSync(temporary, { force: true });
    try {
        linkSync(src, temporary);
    } catch {
        // EXDEV: a worktree's node_modules is an overlay on another filesystem. The times let `current` know it later.
        copyFileSync(src, temporary);
        utimesSync(temporary, wrote.atime, wrote.mtime);
    }
    renameSync(temporary, dst);
};

// The files a copy holds, relative to it, leaving out its own `node_modules` and build caches.
const heldFiles = (copy) => filesUnder(copy, "", new Set());

// Removes the directories a removal left empty, up to (not including) the copy itself.
const pruneEmpty = (copy, path) => {
    for (let dir = dirname(join(copy, path)); dir !== copy && dir.startsWith(copy); dir = dirname(dir)) {
        if (readdirSync(dir).length > 0) {
            return;
        }
        rmdirSync(dir);
    }
};

/** Brings one copy to `packed` (the source's packed files, relative to `dir`). `{ written, removed }`, the paths each
 *  concerned; with `check`, what would change, and nothing is touched. */
export const syncCopy = (dir, packed, copy, { check = false } = {}) => {
    const written = [];
    const removed = [];
    for (const path of packed) {
        const src = join(dir, path);
        const dst = join(copy, path);
        const wrote = statSync(src);
        if (current(src, wrote, dst, check)) {
            continue;
        }
        written.push(path);
        if (!check) {
            mkdirFor(dst);
            place(src, dst, wrote);
        }
    }
    for (const path of heldFiles(copy)) {
        if (packed.has(path)) {
            continue;
        }
        removed.push(path);
        if (!check) {
            rmSync(join(copy, path), { force: true });
            pruneEmpty(copy, path);
        }
    }
    return { written, removed };
};

const mkdirFor = (file) => {
    const dir = dirname(file);
    if (!existsSync(dir)) {
        // A directory the source gained since install, such as a new `src/<area>/`.
        mkdirSync(dir, { recursive: true });
    }
};

/** Syncs the copies of every workspace package, or of what `forPackage` (a directory or a package name) reads. One
 *  entry per copy that changed, `{ name, copy, written, removed }`, and how many copies were looked at. */
export const syncInjected = ({ forPackage, all = packages, storeDir = join(root, "node_modules/.pnpm"), check = false } = {}) => {
    const start = forPackage === undefined ? undefined : all.find(({ dir, pkg }) => resolve(forPackage) === dir || pkg.name === forPackage);
    if (forPackage !== undefined && start === undefined) {
        return { looked: 0, changed: [] };
    }
    const scope = (start === undefined ? all : dependencyClosure(start, all)).toSorted((a, b) => a.pkg.name.localeCompare(b.pkg.name));
    const stored = existsSync(storeDir) ? readdirSync(storeDir) : [];
    let looked = 0;
    const changed = [];
    for (const entry of scope) {
        const copies = copiesOf(entry, storeDir, stored);
        if (copies.length === 0) {
            continue;
        }
        const packed = packedFiles(entry.dir, entry.pkg);
        for (const copy of copies) {
            looked += 1;
            const { written, removed } = syncCopy(entry.dir, packed, copy, { check });
            if (written.length > 0 || removed.length > 0) {
                changed.push({ name: entry.pkg.name, copy: relative(root, copy), written, removed });
            }
        }
    }
    return { looked, changed };
};

/** One line saying what a sync did (or, with `check`, would do). */
export const syncNote = ({ looked, changed }, { check = false } = {}) => {
    if (changed.length === 0) {
        return `installed copies: ${looked} current`;
    }
    const files = changed.reduce((sum, { written, removed }) => sum + written.length + removed.length, 0);
    const names = [...new Set(changed.map(({ name }) => name))];
    const verb = check ? "stale" : "refreshed from source";
    return `installed copies: ${changed.length} of ${looked} ${verb} (${names.join(", ")}; ${files} files)`;
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const at = process.argv.indexOf("--for");
    const forPackage = at === -1 ? undefined : process.argv[at + 1];
    const check = process.argv.includes("--check");
    const result = syncInjected({ forPackage, check });
    console.log(syncNote(result, { check }));
    if (check) {
        for (const { copy, written, removed } of result.changed) {
            console.log(`${copy}: ${[...written.map((path) => `~ ${path}`), ...removed.map((path) => `- ${path}`)].slice(0, 8).join(", ")}`);
        }
    }
    process.exit(check && result.changed.length > 0 ? 1 : 0);
}
