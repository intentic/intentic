#!/usr/bin/env node
// The `dev.intentic.program` label of the image built from this checkout and its .image-out: what each of its two parts
// is, so that two releases can be told apart exactly (_hosts/ic/src/sandbox/switching). Prints the label's value.
//   node _tools/scripts/image/release-parts.mjs
//
// - `program`: everything the `runtime` stage copies, netd and the third-party packages left out: the folder a running
//   sandbox can be switched to;
// - `deps`: the third-party packages, which the program shares with the image where they are the same;
// - `netd`, `entrypoint`, `runtime`: the parts of the system this checkout builds. The rest of it, the `tools` stage, is
//   named by digest in the `dev.intentic.tools` label;
// - `system`, `needs`, `urgent`: the numbers of the system's declared changes (_tools/checks/lib/system-part.mjs);
// - `main`, `trees`, `files`, `still`: where the program lies (program-layout.mjs).
//
// A label costs no layer and changes no file, so an `ic` that does not know it runs the image as before.

import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { composedDockerfile, instructionsOf, readLedger, revisionsOf, runtimeHash } from "../../checks/lib/system-part.mjs";
import { repoRoot } from "../../constants/src/node.mjs";
import { PROGRAM_LAYOUT } from "./program-layout.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const AT_ONCE = 64;

/** Every path under `path` with its kind, permissions and content, in one order whoever walks it. */
const entriesOf = async (path, name) => {
    const stat = await lstat(path);
    if (stat.isSymbolicLink()) {
        return [[name, () => readlink(path).then((to) => `link ${to}`)]];
    }
    if (!stat.isDirectory()) {
        const mode = (stat.mode & 0o777).toString(8);
        return [[name, () => readFile(path).then((bytes) => `file ${mode} ${sha256(bytes)}`)]];
    }
    const names = (await readdir(path)).toSorted();
    const below = [];
    for (let at = 0; at < names.length; at += AT_ONCE) {
        below.push(...(await Promise.all(names.slice(at, at + AT_ONCE).map((entry) => entriesOf(join(path, entry), `${name}/${entry}`)))));
    }
    return [[name, async () => "dir"], ...below.flat()];
};

/** One hash over trees and files, each `[path, the name it counts under]`. A path that is missing counts as missing. */
export const treesHash = async (trees) => {
    const all = await Promise.all(
        trees.map(([path, name]) =>
            entriesOf(path, name).catch((error) => (error.code === "ENOENT" ? [[name, async () => "missing"]] : Promise.reject(error))),
        ),
    );
    const entries = all.flat();
    const hash = createHash("sha256");
    for (let at = 0; at < entries.length; at += AT_ONCE) {
        const said = await Promise.all(entries.slice(at, at + AT_ONCE).map(async ([name, content]) => `${name}\0${await content()}\n`));
        said.forEach((line) => hash.update(line));
    }
    return hash.digest("hex");
};

/** What the `runtime` stage copies: `[from the trees context or the repository, source]`, static layer roots included. */
export const copiesOf = (dockerfile) => {
    const instructions = instructionsOf(dockerfile);
    return instructions.slice(instructions.indexOf("FROM tools AS runtime") + 1).flatMap((instruction) => {
        if (!/^COPY\s/u.test(instruction)) {
            return [];
        }
        const words = instruction.replaceAll(/\\\n/gu, " ").split(/\s+/u).slice(1);
        const from = words.includes("--from=trees") ? "trees" : "repository";
        return words
            .filter((word) => !word.startsWith("--"))
            .slice(0, -1)
            .map((source) => [from, source]);
    });
};

const isDeps = (source) => /^layers\/[^/]+-deps\/?$/u.test(source);
// Named apart, or only a new container's: the program does not hold them.
const isSystem = (source) => source === "netd" || /docker-entrypoint\.sh$|claude-policy(?:\/|$)/u.test(source);

/** The label's value for a checkout whose image trees are in `out`. */
export const releaseParts = async (root, out = join(root, ".image-out"), dockerfile = composedDockerfile(root)) => {
    const placed = copiesOf(dockerfile).map(([from, source]) => [
        join(from === "trees" ? out : root, source),
        `${from}/${source.replace(/\/$/u, "")}`,
        source,
    ]);
    // Beside netd in one folder and the daemon's to start.
    const holder = [join(out, "netd/intentic-run-holder"), "trees/netd/intentic-run-holder"];
    const [program, deps, netd, entrypoint] = await Promise.all([
        treesHash([...placed.filter(([, , source]) => !isDeps(source) && !isSystem(source)), holder]),
        treesHash(placed.filter(([, , source]) => isDeps(source))),
        readFile(join(out, "netd/intentic-netd")).then(sha256),
        readFile(join(root, "_sandbox/sandbox/docker-entrypoint.sh")).then(sha256),
    ]);
    return {
        format: 1,
        program,
        deps,
        netd,
        entrypoint,
        runtime: runtimeHash(root, dockerfile),
        ...revisionsOf(readLedger(root)),
        ...PROGRAM_LAYOUT,
    };
};

if (import.meta.main) {
    process.stdout.write(JSON.stringify(await releaseParts(repoRoot(import.meta.url))));
}
