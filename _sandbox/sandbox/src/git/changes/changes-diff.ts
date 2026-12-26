import { lstat, readlink } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { FileDiffs } from "@intentic/sandbox-contract/schemas/git/file-diffs";
import type { GitDiffSide } from "@intentic/sandbox-contract/schemas/git/git";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { opt, present } from "../../opt.js";
import { headShaFromFiles } from "../../store/git/head-files.js";
import { EMPTY_TREE } from "../../workspace/layout/git-layout.js";
import { readWorkspaceFile, readWorkspaceFileWindow, statWorkspaceFileSize } from "../../workspace/files/workspace-files.js";
import { withObjectReads } from "./blob-reader.js";
import { additionPatch, MAX_FILE_DIFF_BYTES, MAX_PATCH_BYTES, partialDiff } from "./diff-partial.js";

// One file's diff, across every pairing the panel lists a row under (staged, unstaged, conflicted, review, commit).
// All compose the same way: both sides read concurrently, then whole text or a bounded patch past diff-partial's cap.
// Each pairing matches the one the row's line counts came from (changes.ts, code-counts.ts); a row and its diff agree.

// One side of a file diff: text, size, or nothing; absent is the empty object (the leg a file doesn't have).
// `bytes` without `text` is too big to ship (patch stands in); `abs` marks a side that's a file, not a git object.
interface DiffSide {
    readonly text?: string;
    readonly binary?: true;
    readonly bytes?: number;
    readonly abs?: string;
}

// Present but too big to send whole, the condition that turns a diff into a patch.
const oversize = (side: DiffSide): boolean => side.text === undefined && side.binary !== true && side.bytes !== undefined;

// A blob side at a git rev-spec: `HEAD:path` for the commit, `:0:path` for the index (absent for a conflicted path). A
// spec that names nothing (an added file, an unborn ref, a path not in the index) is no side.
type Blobs = (spec: string) => Promise<DiffSide>;

const textSide = (content: string, bytes: number): DiffSide => (content.includes("\0") ? { binary: true, bytes } : { text: content, bytes });

// Through a runner a caller passed in (a test double), a process for the size and one for the bytes.
const blobsByRunner =
    (dir: string, git: GitRunner): Blobs =>
    async (spec) => {
        try {
            const bytes = Number((await git(dir, ["cat-file", "-s", spec])).stdout.trim());
            return bytes > MAX_FILE_DIFF_BYTES ? { bytes } : textSide((await git(dir, ["cat-file", "-p", spec])).stdout, bytes);
        } catch {
            // Absent at that spec, no side.
        }
        return {};
    };

// `run` with the blob reads of one request, over the daemon's own git with no process a side: two or more of them a
// file, each waiting its turn on a busy machine, were what a diff took to open.
const reading = async <T>(dir: string, git: GitRunner, run: (blob: Blobs) => Promise<T>): Promise<T> => {
    if (git !== defaultGit) {
        return run(blobsByRunner(dir, git));
    }
    // Asked once a request, off the files: named by its sha, HEAD's side comes from the resident reader too.
    let head: Promise<string | undefined> | undefined;
    const settled = async (spec: string): Promise<string> => {
        if (!spec.startsWith("HEAD:")) {
            return spec;
        }
        // a HEAD this cannot read is git's to resolve, in the reader started for this request.
        const sha = await (head ??= headShaFromFiles(dir).catch(() => undefined));
        return sha === undefined ? spec : `${sha}${spec.slice("HEAD".length)}`;
    };
    return withObjectReads(dir, (read) =>
        run(async (spec) => {
            const found = await read(await settled(spec), MAX_FILE_DIFF_BYTES);
            if (found?.type !== "blob") {
                return {};
            }
            return found.content === undefined ? { bytes: found.size } : textSide(found.content.toString("utf8"), found.size);
        }),
    );
};

// The file as it sits on disk. The route has already validated that `path` stays inside `dir` (resolveWithin).
const worktreeSide = async (abs: string): Promise<DiffSide> => {
    // Git versions a symlink's target text, not what it points at. Following a directory link used to give no side
    // at all, so an untracked skill link appeared as "No changes: both sides are identical".
    if ((await lstat(abs).catch(undefinedIfMissing))?.isSymbolicLink() === true) {
        const text = await readlink(abs);
        return { text, bytes: Buffer.byteLength(text) };
    }
    const bytes = await statWorkspaceFileSize(abs);
    if (bytes === undefined) {
        return {};
    }
    if (bytes > MAX_FILE_DIFF_BYTES) {
        return { bytes, abs };
    }
    const content = await readWorkspaceFile(abs);
    if (content === undefined) {
        return {};
    }
    return content.includes("\0") ? { binary: true, bytes, abs } : { text: content, bytes, abs };
};

const wholeDiff = (before: DiffSide, after: DiffSide): FileDiff => present({ before: before.text, after: after.text, binary: before.binary || after.binary });

// Either side binary makes the whole diff binary; either side oversized turns it into a patch (diff-partial.ts).
// Sides are promises, not values, so they read concurrently; `patchTail` is a thunk since the ask can depend on them.
const composeDiff = async (
    dir: string,
    beforeSide: Promise<DiffSide>,
    afterSide: Promise<DiffSide>,
    patchTail: (before: DiffSide) => readonly string[],
    git: GitRunner,
): Promise<FileDiff> => {
    const [before, after] = await Promise.all([beforeSide, afterSide]);
    if (oversize(before) || oversize(after)) {
        // No before side plus a file on disk is untracked: git compares index against tree and sees nothing.
        // Nothing to diff; the file is the change, so a bounded head of it is written out as additions (additionPatch).
        const head = before.bytes === undefined && after.abs !== undefined ? await readWorkspaceFileWindow(after.abs, 0, MAX_PATCH_BYTES) : undefined;
        if (head !== undefined) {
            // Same NUL test the sides get, applied here since an oversized file is never otherwise read.
            if (head.content.includes("\0")) {
                return { binary: true, partial: { afterBytes: after.bytes } };
            }
            const { patch, more } = additionPatch(head.content, head.offset + head.bytes >= head.size);
            return { partial: { afterBytes: after.bytes, patch, ...opt("more", more || undefined) } };
        }
        const { binary, partial } = await partialDiff(async (args) => (await git(dir, args)).stdout, patchTail(before), {
            before: before.bytes,
            after: after.bytes,
        });
        return { ...present({ binary: binary || before.binary || after.binary || undefined }), partial };
    }
    return wholeDiff(before, after);
};

// What one diff compares, as each pairing below names it: its two sides, and the arguments a patch of it is made with.
interface Pairing {
    readonly before: (dir: string, path: string, blob: Blobs) => Promise<DiffSide>;
    readonly after: (dir: string, path: string, blob: Blobs) => Promise<DiffSide>;
    readonly patch: (path: string, before: DiffSide) => readonly string[];
}

const onDisk: Pairing["after"] = (dir, path) => worktreeSide(join(dir, path));
const blobAt =
    (ref: string): Pairing["before"] =>
    (_dir, path, blob) =>
        blob(`${ref}:${path}`);

const pairDiff = async (dir: string, path: string, pair: Pairing, blob: Blobs, git: GitRunner): Promise<FileDiff> =>
    composeDiff(dir, pair.before(dir, path, blob), pair.after(dir, path, blob), (before) => pair.patch(path, before), git);

const oneDiff = (dir: string, path: string, pair: Pairing, git: GitRunner): Promise<FileDiff> => reading(dir, git, (blob) => pairDiff(dir, path, pair, blob, git));

// The `ref` blob (a review's base sha) vs the working tree; the only diff a never-checked-out worktree offers.
const againstRef = (ref: string): Pairing => ({ before: blobAt(ref), after: onDisk, patch: (path) => [ref, "--", path] });
// Two blobs, no disk: againstRef's counterpart for an archived agent, whose after-side is on agent/<id>.
const betweenRefs = (base: string, tip: string): Pairing => ({ before: blobAt(base), after: blobAt(tip), patch: (path) => [base, tip, "--", path] });

const WORKING: Readonly<Record<GitDiffSide, Pairing>> = {
    // Index vs HEAD: what a Staged row lists, and what a bare `git commit` would record.
    // Not HEAD↔worktree: a partially staged file's two diffs differ, why the panel lists both sides.
    staged: { before: blobAt("HEAD"), after: blobAt(":0"), patch: (path) => ["--cached", "--", path] },
    // Worktree vs index, the diff an Unstaged row lists; an untracked file has no index entry, so it's an addition.
    unstaged: { before: blobAt(":0"), after: onDisk, patch: (path) => ["--", path] },
    // Unmerged path: HEAD vs the worktree (what you had against what the merge left, conflict markers and all).
    // `:0:` isn't used: an unmerged path has no stage 0 (ours/theirs sit at stages 2/3), so it would read as absent.
    conflicted: { before: blobAt("HEAD"), after: onDisk, patch: (path) => ["HEAD", "--", path] },
};

export const workingFileDiff = (dir: string, path: string, ref: string, git: GitRunner = defaultGit): Promise<FileDiff> => oneDiff(dir, path, againstRef(ref), git);
export const refFileDiff = (dir: string, path: string, base: string, tip: string, git: GitRunner = defaultGit): Promise<FileDiff> => oneDiff(dir, path, betweenRefs(base, tip), git);
export const stagedFileDiff = (dir: string, path: string, git: GitRunner = defaultGit): Promise<FileDiff> => oneDiff(dir, path, WORKING.staged, git);
export const unstagedFileDiff = (dir: string, path: string, git: GitRunner = defaultGit): Promise<FileDiff> => oneDiff(dir, path, WORKING.unstaged, git);
export const conflictedFileDiff = (dir: string, path: string, git: GitRunner = defaultGit): Promise<FileDiff> => oneDiff(dir, path, WORKING.conflicted, git);

// Both sides of a file at a commit: blob at the first parent vs at `<sha>`; root/added has no before, deleted no after.
// The one pairing that isn't fixed: `<sha>^` fails at a root commit, so it diffs against the empty tree instead.
export const commitFileDiff = (dir: string, sha: string, path: string, git: GitRunner = defaultGit): Promise<FileDiff> =>
    oneDiff(
        dir,
        path,
        { before: blobAt(`${sha}^`), after: blobAt(sha), patch: (at, before) => [before.bytes === undefined ? EMPTY_TREE : `${sha}^`, sha, "--", at] },
        git,
    );

// SEVERAL AT ONCE, for a review reading ahead of the click (sandbox-contract schemas/git/file-diffs.ts). In the order
// asked, stopping once the answer holds as much as one should: the reader wants its first files soon, and asks again for
// the rest. A file with a side too large to send whole is left without a diff, since making its patch is a git process
// for a row nobody may open.
const DIFFS_AT_ONCE = 8;
const MAX_DIFFS_BYTES = 3 * 1024 * 1024;

/** One file of several: its path, checked by the caller, and what it is compared with. Undefined is one refused. */
export interface DiffAsk {
    readonly path: string;
    readonly pair: Pairing;
}

export const askWorking = (path: string, side: GitDiffSide): DiffAsk => ({ path, pair: WORKING[side] });
export const askAgainstRef = (path: string, ref: string): DiffAsk => ({ path, pair: againstRef(ref) });
export const askBetweenRefs = (path: string, base: string, tip: string): DiffAsk => ({ path, pair: betweenRefs(base, tip) });

const diffAmongOthers = async (dir: string, ask: DiffAsk | undefined, blob: Blobs): Promise<FileDiff | undefined> => {
    if (ask === undefined) {
        return undefined;
    }
    const [before, after] = await Promise.all([ask.pair.before(dir, ask.path, blob), ask.pair.after(dir, ask.path, blob)]);
    return oversize(before) || oversize(after) ? undefined : wholeDiff(before, after);
};

export const fileDiffs = (dir: string, asks: readonly (DiffAsk | undefined)[], git: GitRunner = defaultGit): Promise<FileDiffs> =>
    reading(dir, git, async (blob) => {
        const diffs: { diff?: FileDiff }[] = [];
        let sent = 0;
        for (let from = 0; from < asks.length && sent < MAX_DIFFS_BYTES; from += DIFFS_AT_ONCE) {
            // one unreadable file is left to be asked for alone, where its reason is said, rather than failing the rest.
            const read = await Promise.all(asks.slice(from, from + DIFFS_AT_ONCE).map((ask) => diffAmongOthers(dir, ask, blob).catch(() => undefined)));
            for (const diff of read) {
                diffs.push(diff === undefined ? {} : { diff });
                sent += (diff?.before?.length ?? 0) + (diff?.after?.length ?? 0);
            }
        }
        return { diffs };
    });
