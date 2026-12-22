import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

// What a certified freeze read, so the next one can be skipped without loading a module. The freeze runs under the repo
// lock after every land that touches daemon or contract source, and a person's Commit waits for it: 1.4 s warm, 6 s
// cold, though it loads a fifth of the daemon's modules and nearly every land leaves all of those as they were
// (measured 2026-12-22). `freeze-inputs.ts` certifies the shapes once they are computed; this is the same promise asked
// earlier, off the files they are computed from. Never shipped, never committed (.cache/). Node imports and erasable
// types only: scripts/state-freeze-fresh.mjs runs it with plain `node`.

/** Where the last certified freeze left its closure, package-relative. */
export const CLOSURE_FILE = ".cache/state-freeze.json";

interface Closure {
    // Repo-relative, forward slashes, sorted: every file of this repository the freeze had loaded or read by its end.
    readonly files: readonly string[];
    readonly digest: string;
}

// The versions actually installed, which stand for every module loaded from node_modules.
const INSTALLED = "node_modules/.pnpm/lock.yaml";

// The files among `loaded` that are this repository's own.
const ownFiles = (repo: string, loaded: readonly string[]): string[] =>
    [...new Set(loaded.map((file) => relative(repo, file).split("\\").join("/")))].filter((path) => path.split("/")[0] !== ".." && !path.includes("node_modules/")).toSorted();

// Every release a shape may be dated by, by what it points at and its day.
const releaseTags = (repo: string): string =>
    // allow(process-tiers): two scripts' own process, one of them plain `node`, where the daemon's process helpers do not load
    execFileSync("git", ["-C", repo, "for-each-ref", "--format=%(refname) %(objectname) %(creatordate:iso-strict)", "refs/tags"], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
    });

// Throws where any of it cannot be read, which every caller takes as "not known to be the same".
const digestOf = (repo: string, files: readonly string[]): string => {
    const hash = createHash("sha256").update(releaseTags(repo));
    for (const path of [INSTALLED, ...files]) {
        hash.update(`\0${path}\0`).update(readFileSync(join(repo, path)));
    }
    return hash.digest("hex");
};

/** Records what a certified freeze loaded (`loaded`, absolute paths), or forgets the last record when it was not certified. */
export const recordClosure = (repo: string, packageDir: string, loaded: readonly string[] | undefined): void => {
    const file = join(packageDir, CLOSURE_FILE);
    rmSync(file, { force: true });
    if (loaded === undefined) {
        return;
    }
    const files = ownFiles(repo, loaded);
    try {
        const closure: Closure = { files, digest: digestOf(repo, files) };
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(closure));
    } catch {
        // allow(silent-catch): no record only means the next freeze runs in full
    }
};

/** Whether a freeze run now would load and read exactly what the last certified one did, and so write nothing. */
export const closureUnchanged = (repo: string, packageDir: string): boolean => {
    try {
        // SAFETY: written by recordClosure alone; anything else fails the reads or the comparison below.
        const { files, digest } = JSON.parse(readFileSync(join(packageDir, CLOSURE_FILE), "utf8")) as Closure;
        return files.length > 0 && digestOf(repo, files) === digest;
    } catch {
        // allow(silent-catch): no record, or a file of it gone: the freeze runs
        return false;
    }
};
