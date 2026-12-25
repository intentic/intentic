import { defaultGit, type GitRunner, politeGit } from "@intentic/base/git";

// WHAT COMMITS ALREADY DECIDE, ASKED ONCE. Whether one commit descends from another and what differs between two trees
// hold for as long as the commits do, and an open review, the standings and a sync asked git for the same ones on every
// pass (2026-12-25). Kept for ten minutes rather than for good: a shallow clone deepened, or a
// replacement ref, gives the same two commits another history.
const AGE_MS = 10 * 60_000;
// What is held is counted in rows (a path, a commit), not in answers: a branch a thousand commits behind differs from the
// main line in thousands of paths, and is asked about again at every commit there.
const MAX_ROWS = 200_000;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Whether what `git` says of these revs may be kept: every one a full commit name (a branch's name or HEAD moves, and is
 *  always asked), and the runner one of the daemon's own, as on the checkout feed. */
export const keptBySha = (revs: readonly string[], git: GitRunner): boolean =>
    (git === defaultGit || git === politeGit) && revs.every((rev) => FULL_SHA.test(rev));

interface Kept {
    readonly at: number;
    readonly value: Promise<unknown>;
    // How many rows it holds; one until git has answered.
    rows: number;
    // A politeGit run not answered yet, which may be parked behind the bulk cap: no interactive asker waits for it.
    parked: boolean;
}
const kept = new Map<string, Kept>();
let rowsKept = 0;

const rowsOf = (value: unknown): number => {
    if (Array.isArray(value)) {
        return value.length;
    }
    if (value instanceof Map || value instanceof Set) {
        return value.size;
    }
    return typeof value === "object" && value !== null ? Object.values(value).reduce<number>((sum, held) => sum + rowsOf(held), 0) : 1;
};
const weigh = (entry: Kept, value: unknown): void => {
    const rows = 1 + rowsOf(value);
    rowsKept += rows - entry.rows;
    entry.rows = rows;
};
const drop = (key: string): void => {
    rowsKept -= kept.get(key)?.rows ?? 0;
    kept.delete(key);
};
// Past their age first (the oldest are first in, and none is moved), then whatever is over the limit.
const trim = (now: number): void => {
    for (const [oldest, { at }] of kept) {
        if (rowsKept <= MAX_ROWS && now - at < AGE_MS) {
            break;
        }
        drop(oldest);
    }
};

/** `read`'s answer for `revs` in the repository at `dir`, kept where it may be (keptBySha). A failure is not, and each asker
 *  gets a copy of its own. */
export const readBySha = async <T>(kind: string, dir: string, revs: readonly string[], git: GitRunner, read: () => Promise<T>): Promise<T> => {
    if (!keptBySha(revs, git)) {
        return read();
    }
    const now = Date.now();
    trim(now);
    const key = `${kind}\u0000${dir}\u0000${revs.join("\u0000")}`;
    const held = kept.get(key);
    if (held !== undefined && !(held.parked && git === defaultGit)) {
        return structuredClone((await held.value) as T);
    }
    drop(key);
    const entry: Kept = { at: now, value: read(), rows: 1, parked: git === politeGit };
    rowsKept += 1;
    kept.set(key, entry);
    try {
        const value = (await entry.value) as T;
        entry.parked = false;
        if (kept.get(key) === entry) {
            weigh(entry, value);
            trim(now);
        }
        return structuredClone(value);
    } catch (error) {
        if (kept.get(key) === entry) {
            drop(key);
        }
        throw error;
    }
};
