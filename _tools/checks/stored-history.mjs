#!/usr/bin/env node
// A stored document's history is append-only once released: every conversion the last release (lib/last-release.mjs)
// shipped in a `history` (defineDocument, the sandbox's store/evolution/documents.ts) is still there, unchanged and in
// its place, and anything new comes after it. Files that release wrote are brought forward by exactly its conversions,
// so an edited, reordered or removed one reads them wrong. How a history and its entries are read is
// lib/stored-history.mjs. A shipped conversion that is right to change says why with `// allow(stored-history): <reason>`
// on it or above it, or above its `history:` for the whole list.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { keptAnswer } from "./lib/kept.mjs";
import { lastRelease, RELEASE_REF_ENV } from "./lib/last-release.mjs";
import { cannotMeasure, finish } from "./lib/report.mjs";
import { git, root } from "./lib/repo.mjs";
import { historiesOf, shippedChanges } from "./lib/stored-history.mjs";

// Shipped modules only: a suite or a fixture defines documents of its own, and generated trees are derived.
const SHIPPED = (path) => !/\.(?:test|spec|testing)\.ts$|\/(?:generated|e2e)\/|\.d\.ts$/u.test(path);
const SELF = "_tools/checks/";

// Unmeasured rather than passed when CI could not find the release, so a lost tag is seen; locally it is a note.
const release = lastRelease();
const NO_RELEASE = `no release tag (vX.Y.Z) to compare the histories with, locally or from origin`;
if (release === undefined && process.env.CI !== undefined) {
    cannotMeasure(`stored-history: ${NO_RELEASE}; set ${RELEASE_REF_ENV} or fetch the tags`);
}

// Paths `git grep` lists at `rev` (undefined: the working tree, untracked files too) for `pattern`. In the C locale, where
// libc matches these ASCII patterns byte by byte, and on four threads rather than one per core: the check's CPU went from
// 4.1 s, over a quarter of a turn's end, to 1.4 s (2026-12-30). A name followed by a letter outside ASCII matches here and
// not in the other locale, which reads one module more.
const grepped = (rev, pattern) => {
    const [where, commit] = rev === undefined ? [["--untracked"], []] : [[], [rev]];
    const listed = spawnSync("git", ["-c", "grep.threads=4", "grep", ...where, "-l", "-E", pattern, ...commit, "--", "*.ts"], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, LC_ALL: "C" },
        maxBuffer: 64 * 1024 * 1024,
    });
    return (listed.status === 0 ? listed.stdout : "")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => (rev === undefined ? line : line.slice(rev.length + 1)))
        .filter((path) => SHIPPED(path) && !path.startsWith(SELF));
};

// Each of `paths` at `rev` in one git process, or from disk for the working tree.
const readAll = (rev, paths) => {
    if (rev === undefined) {
        return paths.filter((path) => existsSync(join(root, path))).map((path) => [path, readFileSync(join(root, path), "utf8")]);
    }
    const asked = spawnSync("git", ["cat-file", "--batch"], {
        cwd: root,
        input: paths.map((path) => `${rev}:${path}`).join("\n"),
        maxBuffer: 256 * 1024 * 1024,
    });
    if (asked.status !== 0) {
        cannotMeasure(`stored-history: git cat-file could not read ${rev}`);
    }
    const out = asked.stdout;
    const read = [];
    let at = 0;
    for (const path of paths) {
        const headerEnd = out.indexOf(10, at);
        const [, kind, size] = out.subarray(at, headerEnd).toString("utf8").split(" ");
        at = headerEnd + 1;
        if (kind === "blob") {
            read.push([path, out.subarray(at, at + Number(size)).toString("utf8")]);
            at += Number(size) + 1;
        }
    }
    return read;
};

// Every module defining a document at `rev`, then each module exporting a name an entry stands on, until none is missing.
const historiesAt = (rev) => {
    const files = new Map(readAll(rev, grepped(rev, String.raw`defineDocument\(`)));
    for (let round = 0; round < 4; round++) {
        const { unresolved } = historiesOf(files);
        const wanted = [...unresolved].filter((name) => /^[\w$]+$/u.test(name));
        if (wanted.length === 0) {
            break;
        }
        const more = grepped(rev, String.raw`^export (const|let|(async )?function\*?) (${wanted.join("|")})\b`).filter((path) => !files.has(path));
        if (more.length === 0) {
            break;
        }
        for (const [path, text] of readAll(rev, more)) {
            files.set(path, text);
        }
    }
    return historiesOf(files);
};

// What a release shipped never changes, and reading it out of git is most of this check (2026-12-25: 2.2 s of 3.0 s, at
// each turn's end), so it is kept by the release's commit and the code that reads it.
const READERS = ["stored-history.mjs", "lib/stored-history.mjs", "lib/code-mask.mjs"];
const shippedBy = (rev) => {
    const inputs = [git("rev-parse", `${rev}^{commit}`) ?? rev, ...READERS.map((file) => readFileSync(join(import.meta.dirname, file)))];
    return { histories: new Map(keptAnswer("stored-history", inputs, () => [...historiesAt(rev).histories])) };
};

const base = release === undefined ? undefined : shippedBy(release);
const linesOf = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8").split("\n") : []);
const changes = base === undefined ? [] : shippedChanges(base, historiesAt(undefined), linesOf);
const problems = changes.map(
    ({ key, path, line, index, excerpt, gone }) =>
        `${path}:${line}  ${key}: conversion ${index + 1} as ${release} shipped it (${excerpt}) is ${gone ? "gone" : "changed or moved"}`,
);

const entries = [...(base?.histories.values() ?? [])].reduce((sum, { entries: list }) => sum + list.length, 0);
finish(
    [
        [
            `A conversion ${release} shipped was edited, reordered or removed: files that release wrote convert only through the history it shipped, so put it back as it was and append the new conversion after the last one`,
            problems,
        ],
    ],
    [
        base === undefined
            ? `stored histories: ${NO_RELEASE}, so nothing compared`
            : `stored histories: the ${entries} conversions ${release} shipped in ${base.histories.size} histories are each still in place, unchanged`,
    ],
);
