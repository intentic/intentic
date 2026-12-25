// A NUMBER FOR WHAT A PATH HOLDS, in place of when it was written: the same in every checkout that holds the same thing,
// for a cache that tells a changed file by its mtime (knip-preload.mjs). A tracked file git reads as unchanged has its
// blob's id, which costs no read; any other is hashed as git would. A directory's is its listing, names and kinds, which
// is what a glob over it can depend on.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { sep } from "node:path";

// 52 bits: exact as a double, and in range as a Date's milliseconds.
const STAMP_DIGITS = 13;
const numberOf = (hex) => Number.parseInt(hex.slice(0, STAMP_DIGITS), 16);

const kindOf = (entry) => (entry.isDirectory() ? `d` : entry.isSymbolicLink() ? `l` : `f`);

// Asked of the checkout's own index, not a copy of it a caller may have named (GIT_INDEX_FILE, new-files-index.mjs):
// git trusts an entry's times against the index file's own, and a copy is newer than an edit the original would doubt.
const gitPaths = (root, ...args) => {
    const { GIT_INDEX_FILE: _copy, ...env } = process.env;
    const { status, stdout } = spawnSync(`git`, args, { cwd: root, encoding: `utf8`, env, maxBuffer: 256 * 1024 * 1024 });
    return status === 0 ? stdout.split(`\0`).filter(Boolean) : undefined;
};

// `<mode> <sha> <stage>\t<path>`, regular files at stage 0 alone: a link's blob is where it points, not what is there.
const TRACKED = /^100\d{3} ([0-9a-f]{40,64}) 0\t(.+)$/su;

// The blob of each tracked file whose text is still what the index holds; none when git cannot say, which hashes every file.
const cleanBlobs = (root) => {
    const tracked = gitPaths(root, `ls-files`, `-s`, `-z`);
    const edited = gitPaths(root, `diff-files`, `--name-only`, `-z`);
    if (tracked === undefined || edited === undefined) {
        return new Map();
    }
    const blobs = new Map(
        tracked.flatMap((line) => {
            const [, sha, path] = TRACKED.exec(line) ?? [];
            return path === undefined ? [] : [[path, sha]];
        }),
    );
    for (const path of edited) {
        blobs.delete(path);
    }
    return blobs;
};

/** The stamps of the tree at `root`, each worked out once. Paths are absolute; `covers` says which it answers for. */
export const contentStamps = (root) => {
    const inside = root + sep;
    const kept = new Map();
    const once = (path, compute) => {
        if (!kept.has(path)) {
            kept.set(path, compute());
        }
        return kept.get(path);
    };
    let blobs;
    return {
        covers: (path) => (path === root || path.startsWith(inside)) && !path.includes(`${sep}node_modules`),
        file: (path) =>
            once(path, () => {
                blobs ??= cleanBlobs(root);
                const blob = blobs.get(path.slice(inside.length));
                if (blob !== undefined) {
                    return numberOf(blob);
                }
                const text = readFileSync(path);
                return numberOf(createHash(`sha1`).update(`blob ${text.length}\0`).update(text).digest(`hex`));
            }),
        directory: (path) =>
            once(path, () => {
                const listing = readdirSync(path, { withFileTypes: true }).map((entry) => `${kindOf(entry)}${entry.name}`);
                return numberOf(createHash(`sha1`).update(listing.toSorted().join(`\0`)).digest(`hex`));
            }),
    };
};
