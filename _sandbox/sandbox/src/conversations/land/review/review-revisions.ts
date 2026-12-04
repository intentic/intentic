import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { mapPool } from "@intentic/base/async";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { MAX_FILE_DIFF_BYTES } from "../../../git/changes/diff-partial.js";

// Which version of each review row's diff it is (`revision` on an agent's review and history rows). The reader's
// "reviewed" mark is held against it, so it has to move with either side of the diff, an edit that keeps the line
// counts included, and hold still on a re-read that changed nothing.
//
// It is the two sides' blob names, digested short. One `diff --raw` names most of them for free: the anchor's always,
// and the post-image's whenever the file sits in a commit or its index entry still matches the disk, which is every
// file once a turn's work is captured. A file edited since (git prints zeros there) or an untracked one is hashed by
// git's own `hash-object`, filters applied, so it gets the name a commit of the same bytes will, and capturing it moves
// nothing. That hash is kept by the file's size, mtime and inode, so a re-read hashes only what was written since.
// A file past MAX_FILE_DIFF_BYTES, or anything not a plain file, is named by those stat fields instead and never read
// whole, at the price of reading as changed once when its bytes are committed unchanged.

// Git's name for a side that is not there (an added file's anchor, a deleted file's post-image) or that it did not
// read (a post-image on disk the index does not match).
const UNNAMED = /^0+$/u;
const ABSENT = "-";

interface Names {
    readonly before: string | undefined;
    readonly after: string | undefined;
}
const nameOf = (id: string): string | undefined => (UNNAMED.test(id) ? undefined : id);

// `diff --raw -z`: `:<mode> <mode> <src> <dst> <status>`, then the path, or for a rename or copy its source and then the
// path. Keyed by the path a row carries.
export const parseRawZ = (stdout: string): Map<string, Names> => {
    const parts = stdout.split("\0");
    const names = new Map<string, Names>();
    let cursor = 0;
    while (cursor < parts.length) {
        const head = parts[cursor] ?? "";
        if (!head.startsWith(":")) {
            break;
        }
        const [, , before = "", after = "", status = ""] = head.slice(1).split(" ");
        const paired = status.startsWith("R") || status.startsWith("C");
        const path = parts[cursor + (paired ? 2 : 1)] ?? "";
        cursor += paired ? 3 : 2;
        if (path === "") {
            break;
        }
        names.set(path, { before: nameOf(before), after: nameOf(after) });
    }
    return names;
};

// Hashes taken, by the file and the stat fields they were taken at; FIFO past the limit.
const HASH_LIMIT = 8_000;
const hashed = new Map<string, string>();
const keep = (key: string, name: string): void => {
    hashed.set(key, name);
    if (hashed.size > HASH_LIMIT) {
        const oldest = hashed.keys().next();
        if (!oldest.done) {
            hashed.delete(oldest.value);
        }
    }
};

const STAT_LANES = 16;
// Paths per `hash-object`, as presenceOf batches its own (agent-changes.ts).
const HASH_CHUNK = 100;

// The post-image name of each path git left to the disk. A file gone since the scan is absent, as its next scan says.
const diskNames = async (dir: string, paths: readonly string[], git: GitRunner): Promise<ReadonlyMap<string, string>> => {
    const names = new Map<string, string>();
    const unhashed = new Map<string, string>();
    await mapPool(paths, STAT_LANES, async (path) => {
        const abs = join(dir, path);
        // allow(silent-catch): a file gone since the scan has no post-image, which is what the next scan reads too.
        const stat = await lstat(abs).catch(() => undefined);
        if (stat === undefined) {
            names.set(path, ABSENT);
            return;
        }
        const stamp = `s:${stat.size}:${stat.mtimeMs}:${stat.ino}`;
        const key = `${abs}\u0000${stamp}`;
        names.set(path, hashed.get(key) ?? stamp);
        if (!hashed.has(key) && stat.isFile() && stat.size <= MAX_FILE_DIFF_BYTES) {
            unhashed.set(path, key);
        }
    });
    // In row order, so which files share a spawn does not depend on which stat answered first.
    const batch = paths.filter((path) => unhashed.has(path));
    for (let cursor = 0; cursor < batch.length; cursor += HASH_CHUNK) {
        const chunk = batch.slice(cursor, cursor + HASH_CHUNK);
        try {
            const ids = (await git(dir, ["hash-object", "--", ...chunk])).stdout.trim().split("\n");
            for (const [index, path] of chunk.entries()) {
                const id = ids[index];
                const key = unhashed.get(path);
                if (id !== undefined && id !== "" && key !== undefined) {
                    names.set(path, id);
                    keep(key, id);
                }
            }
            // allow(silent-catch): a file that vanished mid-batch fails the batch, whose files keep their stat names.
        } catch {
            // Each keeps the stat name set above, which still moves when the file does.
        }
    }
    return names;
};

const digest = (before: string, after: string): string => createHash("sha1").update(`${before}\u0000${after}`).digest("hex").slice(0, 16);

// One revision per row, in row order. `range` is the diff the rows were read with: `[from]` against the checkout at
// `dir`, whose disk holds the post-images git did not name, or `[from, tip]` between two commits in the repo at `dir`.
export const revisionsOf = async (dir: string, range: readonly string[], rows: readonly GitChange[], git: GitRunner = defaultGit): Promise<string[]> => {
    if (rows.length === 0) {
        return [];
    }
    // The same rename detection as the rows' own scan, so a renamed row is found under the path it carries.
    const named = parseRawZ((await git(dir, ["diff", "--raw", "-z", "--no-abbrev", "--find-renames", ...range])).stdout);
    const onDisk = range.length === 1 ? rows.filter((row) => row.status !== "deleted" && named.get(row.path)?.after === undefined) : [];
    const disk = await diskNames(
        dir,
        onDisk.map((row) => row.path),
        git,
    );
    return rows.map((row) => {
        const names = named.get(row.path);
        const after = row.status === "deleted" ? ABSENT : (names?.after ?? disk.get(row.path) ?? ABSENT);
        return digest(names?.before ?? ABSENT, after);
    });
};
