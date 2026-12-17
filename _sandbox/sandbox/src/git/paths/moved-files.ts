import { stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { chunkPaths } from "../changes/changes-index.js";
import { headSha } from "../changes/changes.js";

// Detects untracked files that are the destination of a tracked file or folder move against HEAD, so a save that
// commits the deletion of the old path never leaves the moved copy out as bulk or oversized scratch (GitHub issue #76).

const ZERO_SHA = /^0+$/;
// Maximum deleted paths sharing one lookup key before we skip voting on that key to avoid O(N*M) on generic names.
const MAX_KEY_FANOUT = 8;
// Candidate folder moves evaluated per scan, most voted first.
const MAX_CANDIDATE_MOVES = 16;
// Matched files hashed per candidate move to confirm content matches the deleted tracked files.
const VERIFY_SAMPLE = 32;
const PREFERRED_SAMPLE_BYTES = 1024 * 1024;
// Mass-reformatted folder move threshold: when every file's bytes changed during a large move, matching relative paths
// over half of a deleted folder still proves the move.
const MIN_REFORMATTED_MOVE_FILES = 50;

const baseNameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const lastTwoOf = (path: string): string | undefined => {
    const last = path.lastIndexOf("/");
    if (last === -1) {
        return undefined;
    }
    const prev = path.lastIndexOf("/", last - 1);
    return path.slice(prev + 1);
};

// The folder move one pair says (`from` -> `to`, each ending in `/` or empty for repo root), or undefined when they
// share no tail or sit in the same folder.
const folderMoveOf = (before: string, after: string): { readonly from: string; readonly to: string } | undefined => {
    const old = before.split("/");
    const now = after.split("/");
    let shared = 0;
    while (shared < old.length && shared < now.length && old[old.length - 1 - shared] === now[now.length - 1 - shared]) {
        shared += 1;
    }
    if (shared === 0) {
        return undefined;
    }
    const from = shared === old.length ? "" : `${old.slice(0, old.length - shared).join("/")}/`;
    const to = shared === now.length ? "" : `${now.slice(0, now.length - shared).join("/")}/`;
    return from === to ? undefined : { from, to };
};

// Every file HEAD tracks that is missing from the working tree (whether staged for deletion or unstaged), mapped to its
// blob sha at HEAD. Empty when HEAD is unborn or nothing is deleted.
export const deletedFromHead = async (dir: string, git: GitRunner = defaultGit): Promise<ReadonlyMap<string, string>> => {
    const head = await headSha(dir, git);
    if (head === undefined) {
        return new Map();
    }
    const { stdout } = await git(dir, ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", "--diff-filter=D", head]);
    const deleted = new Map<string, string>();
    const fields = stdout.split("\0");
    for (let index = 0; index + 1 < fields.length; index += 2) {
        const [, , before, , status] = (fields[index] ?? "").split(" ");
        const path = fields[index + 1] ?? "";
        if (status === "D" && before !== undefined && !ZERO_SHA.test(before) && path !== "") {
            deleted.set(path, before);
        }
    }
    return deleted;
};

const hashFiles = async (dir: string, paths: readonly string[], git: GitRunner): Promise<ReadonlyMap<string, string>> => {
    const hashes = new Map<string, string>();
    for (const chunk of chunkPaths(paths)) {
        // allow(silent-catch): an unhashed chunk proves no move, so its files stay judged as new, as before this check.
        const result = await git(dir, ["hash-object", "--", ...chunk]).catch(() => undefined);
        if (result === undefined) {
            continue;
        }
        const lines = result.stdout.trim().split("\n");
        if (lines.length === chunk.length) {
            chunk.forEach((path, index) => {
                const hash = lines[index];
                if (hash !== undefined && hash !== "") {
                    hashes.set(path, hash);
                }
            });
        }
    }
    return hashes;
};

const addBounded = (map: Map<string, string[]>, key: string, value: string): void => {
    const existing = map.get(key);
    if (existing === undefined) {
        map.set(key, [value]);
    } else if (existing.length <= MAX_KEY_FANOUT) {
        existing.push(value);
    }
};

interface FolderMove {
    readonly from: string;
    readonly to: string;
}

// The deleted paths by base name and by last two segments, each key capped at MAX_KEY_FANOUT + 1 entries.
interface TailIndex {
    readonly byName: ReadonlyMap<string, readonly string[]>;
    readonly byPair: ReadonlyMap<string, readonly string[]>;
}

const tailIndexOf = (deleted: ReadonlyMap<string, string>): TailIndex => {
    const byName = new Map<string, string[]>();
    const byPair = new Map<string, string[]>();
    for (const path of deleted.keys()) {
        addBounded(byName, baseNameOf(path), path);
        const pair = lastTwoOf(path);
        if (pair !== undefined) {
            addBounded(byPair, pair, path);
        }
    }
    return { byName, byPair };
};

const usable = (matches: readonly string[] | undefined): readonly string[] | undefined =>
    matches === undefined || matches.length > MAX_KEY_FANOUT ? undefined : matches;

// The deleted paths `path` may have come from: by base name, else by its last two segments when the name is too common.
const originsOf = (path: string, index: TailIndex): readonly string[] => {
    const pair = lastTwoOf(path);
    return usable(index.byName.get(baseNameOf(path))) ?? usable(pair === undefined ? undefined : index.byPair.get(pair)) ?? [];
};

// Candidate `(from, to)` moves voted on by path tails between `candidates` and `deleted`, most voted first.
const candidateMoves = (candidates: readonly string[], deleted: ReadonlyMap<string, string>): FolderMove[] => {
    const index = tailIndexOf(deleted);
    const votes = new Map<string, FolderMove & { votes: number }>();
    for (const path of candidates.filter((candidate) => !candidate.endsWith("/"))) {
        for (const move of originsOf(path, index).flatMap((oldPath) => folderMoveOf(oldPath, path) ?? [])) {
            const key = `${move.from}\0${move.to}`;
            const entry = votes.get(key) ?? { ...move, votes: 0 };
            entry.votes += 1;
            votes.set(key, entry);
        }
    }
    return [...votes.values()].toSorted((a, b) => b.votes - a.votes || b.from.length - a.from.length).slice(0, MAX_CANDIDATE_MOVES);
};

// Picks up to VERIFY_SAMPLE matched pairs for content hashing, preferring small non-empty files so verification stays fast.
const samplePairs = (pairs: readonly (readonly [string, string])[], sizes: ReadonlyMap<string, number>): readonly (readonly [string, string])[] => {
    const preferred = pairs.filter(([, next]) => {
        const size = sizes.get(next) ?? 0;
        return size > 0 && size <= PREFERRED_SAMPLE_BYTES;
    });
    const pool = preferred.length > 0 ? preferred : pairs;
    if (pool.length <= VERIFY_SAMPLE) {
        return pool;
    }
    const stride = pool.length / VERIFY_SAMPLE;
    return Array.from({ length: VERIFY_SAMPLE }, (_, index) => pool[Math.floor(index * stride)]!);
};

// `[old, new]` for each candidate under `move.to` whose counterpart under `move.from` HEAD tracked and no earlier move claimed.
const pairsOf = (
    move: FolderMove,
    candidates: readonly string[],
    deleted: ReadonlyMap<string, string>,
    moved: ReadonlySet<string>,
    claimed: ReadonlySet<string>,
): [string, string][] =>
    candidates.flatMap((path): [string, string][] => {
        if (path.endsWith("/") || moved.has(path) || !path.startsWith(move.to)) {
            return [];
        }
        const oldPath = `${move.from}${path.slice(move.to.length)}`;
        return !claimed.has(oldPath) && deleted.has(oldPath) ? [[oldPath, path]] : [];
    });

// Whether `pairs` really are `move`: a sampled file still holds the bytes HEAD had at its old place, or, for a large
// move whose every file changed (a mass reformat), its paths cover at least half of what HEAD lost under `move.from`.
const provenMove = async (
    dir: string,
    move: FolderMove,
    pairs: readonly (readonly [string, string])[],
    sizes: ReadonlyMap<string, number>,
    deleted: ReadonlyMap<string, string>,
    git: GitRunner,
): Promise<boolean> => {
    const sample = samplePairs(pairs, sizes);
    const hashes = await hashFiles(dir, sample.map(([, path]) => path), git);
    if (sample.some(([oldPath, path]) => hashes.get(path) === deleted.get(oldPath))) {
        return true;
    }
    if (pairs.length < MIN_REFORMATTED_MOVE_FILES) {
        return false;
    }
    const deletedInFrom = [...deleted.keys()].filter((oldPath) => oldPath.startsWith(move.from)).length;
    return deletedInFrom > 0 && pairs.length * 2 >= deletedInFrom;
};

// Untracked paths in `candidates` that correspond to tracked files deleted from HEAD under a moved folder.
export const movedFolderPaths = async (
    dir: string,
    candidates: readonly string[],
    sizes: ReadonlyMap<string, number>,
    deleted: ReadonlyMap<string, string>,
    git: GitRunner = defaultGit,
): Promise<ReadonlySet<string>> => {
    const moved = new Set<string>();
    if (candidates.length === 0 || deleted.size === 0) {
        return moved;
    }
    const claimed = new Set<string>();
    for (const move of candidateMoves(candidates, deleted)) {
        const pairs = pairsOf(move, candidates, deleted, moved, claimed);
        if (pairs.length > 0 && (await provenMove(dir, move, pairs, sizes, deleted, git))) {
            for (const [oldPath, path] of pairs) {
                claimed.add(oldPath);
                moved.add(path);
            }
        }
    }
    return moved;
};

// The byte size of each blob HEAD tracks at `paths`, read off `ls-tree -l`.
const headBlobSizes = async (dir: string, paths: readonly string[], git: GitRunner): Promise<ReadonlySet<number>> => {
    const sizes = new Set<number>();
    for (const chunk of chunkPaths(paths)) {
        const { stdout } = await git(dir, ["ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD", "--", ...chunk]);
        for (const row of stdout.split("\0")) {
            const size = Number(/^\d+ blob \S+ +(\d+)\t/u.exec(row)?.[1]);
            if (Number.isFinite(size)) {
                sizes.add(size);
            }
        }
    }
    return sizes;
};

// Individual untracked files (e.g. a renamed >50 MiB tracked asset) whose exact content matches a deleted tracked file.
// Only a file the size of some deleted blob is hashed, so a scan never reads gigabytes of new files for nothing.
export const movedBlobPaths = async (
    dir: string,
    paths: readonly string[],
    deleted: ReadonlyMap<string, string>,
    git: GitRunner = defaultGit,
): Promise<ReadonlySet<string>> => {
    if (paths.length === 0 || deleted.size === 0) {
        return new Set();
    }
    const deletedSizes = await headBlobSizes(dir, [...deleted.keys()], git);
    const sized = await Promise.all(paths.map(async (path) => [path, (await stat(join(dir, path)).catch(undefinedIfMissing))?.size] as const));
    const candidates = sized.filter(([, size]) => size !== undefined && deletedSizes.has(size)).map(([path]) => path);
    if (candidates.length === 0) {
        return new Set();
    }
    const deletedShas = new Set(deleted.values());
    const hashes = await hashFiles(dir, candidates, git);
    return new Set(candidates.filter((path) => {
        const hash = hashes.get(path);
        return hash !== undefined && deletedShas.has(hash);
    }));
};
