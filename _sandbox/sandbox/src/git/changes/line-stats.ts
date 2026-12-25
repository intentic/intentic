import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { defaultGit, type GitRunner, politeGit } from "@intentic/base/git";
import type { GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { type LineStats, parseNumstatZ, type StatusV2, withStats } from "./changes-porcelain.js";

// A ROW'S +/- COUNT, KEPT WHILE BOTH OF ITS SIDES STAND. The Changes scan counted every row of a repository again whenever
// any file in it moved: two walks of the tree beside the status that had just named what differs (2026-12-25). What a
// count is made from the status already says: two blobs for a staged row, a blob and the file on disk for an unstaged
// one. So git is asked for the rows whose sides moved, by name.

type Counts = NonNullable<ReturnType<LineStats["get"]>>;

// `.gitattributes` decides what counts as text and is no part of the key, so a count is taken again this often.
const AGE_MS = 10 * 60_000;
const MAX_KEPT = 20_000;
const kept = new Map<string, { readonly at: number; readonly counts: Counts }>();

// Paths named to one `diff`, past which every row is asked for at once: well under the kernel's argument limit.
const NAMED_PATHS = 500;

const numstat = async (dir: string, args: readonly string[], git: GitRunner): Promise<LineStats> =>
    parseNumstatZ((await git(dir, ["diff", "--numstat", "-z", "--find-renames", ...args])).stdout);

// `rows` with their counts from the diff `scope` names, each kept under its stamp; a row without one is counted every time.
const countedBy = async (dir: string, scope: readonly string[], rows: readonly GitChange[], stampOf: (row: GitChange) => string | undefined, git: GitRunner): Promise<GitChange[]> => {
    const own = git === defaultGit || git === politeGit;
    const keyOf = (row: GitChange): string | undefined => {
        const stamp = own ? stampOf(row) : undefined;
        return stamp === undefined ? undefined : `${dir}\u0000${row.path}\u0000${stamp}`;
    };
    const now = Date.now();
    const counts: LineStats = new Map();
    const asked: GitChange[] = [];
    for (const row of rows) {
        const held = kept.get(keyOf(row) ?? "");
        if (held !== undefined && now - held.at < AGE_MS) {
            counts.set(row.path, held.counts);
        } else {
            asked.push(row);
        }
    }
    if (asked.length > 0) {
        const paths = asked.flatMap((row) => (row.from === undefined ? [row.path] : [row.from, row.path]));
        const read = await numstat(dir, paths.length > NAMED_PATHS ? scope : [...scope, "--", ...paths], git);
        for (const row of asked) {
            // No entry is a binary file's answer, or an unread one's: no counts either way.
            const found = read.get(row.path) ?? {};
            counts.set(row.path, found);
            const key = keyOf(row);
            if (key !== undefined) {
                kept.delete(key);
                kept.set(key, { at: now, counts: found });
            }
        }
        for (const [oldest] of kept) {
            if (kept.size <= MAX_KEPT) {
                break;
            }
            kept.delete(oldest);
        }
    }
    return withStats(rows, counts);
};

type Names = Pick<StatusV2, "blobs" | "gitlinks">;

/** The staged rows with their counts against `base`, HEAD's commit. */
export const countedStaged = (dir: string, base: string, rows: readonly GitChange[], { blobs }: Names, git: GitRunner): Promise<GitChange[]> =>
    countedBy(
        dir,
        ["--cached", base],
        rows,
        ({ path, from }) => {
            const names = blobs.get(path);
            return names === undefined ? undefined : `staged ${from ?? ""}\u0000${names.head ?? "-"} ${names.index ?? "-"}`;
        },
        git,
    );

const STAT_LANES = 16;
// A file written this lately may be written again without its times moving, so its count is not kept yet.
const SETTLED_MS = 100;

/** The unstaged rows with their counts against the index. A gitlink's are read every time: what it stands on is another
 *  repository's to move, and its folder says nothing of it. */
export const countedUnstaged = async (dir: string, rows: readonly GitChange[], { blobs, gitlinks }: Names, git: GitRunner): Promise<GitChange[]> => {
    const onDisk = new Map<string, string>();
    await mapPool(rows, STAT_LANES, async ({ path }) => {
        // allow(silent-catch): a file that is gone has one state, whatever the reason it cannot be looked at.
        const file = await lstat(join(dir, path), { bigint: true }).catch(() => undefined);
        if (file === undefined) {
            onDisk.set(path, "gone");
        } else if (Date.now() - Number(file.mtimeMs) > SETTLED_MS) {
            onDisk.set(path, `${file.size} ${file.mtimeNs} ${file.ctimeNs} ${file.ino}`);
        }
    });
    return countedBy(
        dir,
        [],
        rows,
        ({ path, from }) => {
            const file = onDisk.get(path);
            return file === undefined || gitlinks.has(path) ? undefined : `unstaged ${from ?? ""}\u0000${blobs.get(path)?.index ?? "-"} ${file}`;
        },
        git,
    );
};
