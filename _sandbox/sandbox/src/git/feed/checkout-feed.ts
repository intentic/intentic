import { stat } from "node:fs/promises";
import { defaultGit, type GitRunner, politeGit } from "@intentic/base/git";
import { commonDirOf, gitDirOf } from "../../store/git/git-dir.js";
import type { NetdLink } from "../../netd/netd-link.js";
import { seesEveryWrite } from "./whole-sight.js";

// netd counts each watched checkout's changes (_sandbox/netd, feed.blood): a generation that moves whenever anything
// a `git status` there reads may have changed, read only after every write that finished before the question was
// counted. A status read is kept per generation, so a checkout nothing touched answers from memory and spawns no git.

export interface CheckoutFeed {
    // The checkout's generation now, or undefined where nothing is counted: no netd, a directory that is not a
    // checkout, one netd has not finished watching, or one replaced at its path since it was watched. A number handed
    // out for a directory is never handed out for it again, whatever stood there.
    readonly generation: (dir: string) => Promise<number | undefined>;
}

// Checkouts watched at once: the workspace's repositories and the conversations working now; the least recently
// read is let go past it, each watch pinning a checkout's directories in the kernel. Sized from busy multi-agent
// workloads (15-25 concurrent conversations × 12 repositories + workspace + extensions = 200-320 checkouts), keeping
// well under the kernel's 524k per-user inotify default (~96k at ~300 dirs/checkout) without LRU eviction thrashing.
export const MAX_WATCHED = 320;

// A kept reading older than this is taken again whatever the count says: the bound on how long a change the feed
// could not see (a filesystem inotify is blind to) stays unread. A reader that asks for longer gets it only where the feed
// sees every write (whole-sight.ts).
const MAX_AGE_MS = 60_000;

// What a checkout is, as netd watches it: its own directory and its git dir, by device and inode. netd's watches hold
// an inode, not a path, so a checkout moved away or deleted and made again at the same path (an extension update's
// swap, a repository cloned again) went on being counted as the one that left, and a reading kept at its count was
// served for the one standing there now. Undefined for a directory that is no checkout.
const checkoutIdentity = async (dir: string): Promise<{ readonly gitDir: string; readonly identity: string } | undefined> => {
    const gitDir = await gitDirOf(dir);
    if (gitDir === undefined) {
        return undefined;
    }
    // a checkout that cannot be looked at is counted as no checkout, so its reads go to git.
    const stats = await Promise.all([stat(dir), stat(gitDir)]).catch(() => undefined);
    if (stats === undefined) {
        return undefined;
    }
    const [own, admin] = stats;
    return { gitDir, identity: `${own.dev}:${own.ino} ${admin.dev}:${admin.ino}` };
};

// One watch netd was asked to keep: of what, and where its counts start. netd counts a checkout it is asked to watch
// again from zero, so each watch of a directory counts on from above every generation handed out for it before: a
// reading kept at an earlier watch's number never matches a later one.
interface Watch {
    readonly gitDir: string;
    readonly identity: string;
    readonly offset: number;
}

// Verifies an already-watched checkout's directory and gitDir inodes with two stats (no `.git` file read); falls back
// to full `checkoutIdentity` if either stat fails or the directory inode changed.
const sameCheckoutIdentity = async (dir: string, watch: Watch): Promise<boolean> => {
    // a missing or replaced path falls through to full mismatch and releases the stale watch.
    const stats = await Promise.all([stat(dir), stat(watch.gitDir)]).catch(() => undefined);
    if (stats === undefined) {
        return false;
    }
    const [own, admin] = stats;
    return `${own.dev}:${own.ino} ${admin.dev}:${admin.ino}` === watch.identity;
};

export const netdCheckoutFeed = (link: Pick<NetdLink, "tell" | "sync">): CheckoutFeed => {
    // The watch each directory was given, or undefined for one that is no checkout, least recently read first (Map order).
    const watched = new Map<string, Promise<Watch | undefined>>();
    // The highest generation handed out for any directory: every watch counts on from above it, so none repeats a number an
    // earlier watch of its directory gave. One number for all of them, since a directory's own would have to be kept for
    // every checkout the daemon ever read.
    let highest = -1;
    let batch: { readonly dirs: string[]; readonly answer: Promise<(number | null)[]> } | undefined;

    const release = (dir: string, held: Promise<Watch | undefined>): void => {
        // Only the watch this caller read: a newer one taken meanwhile stands.
        if (watched.get(dir) === held) {
            watched.delete(dir);
            link.tell({ kind: "unwatch", dir });
        }
    };

    const watch = (dir: string): Promise<Watch | undefined> => {
        const held = watched.get(dir);
        if (held !== undefined) {
            watched.delete(dir);
            watched.set(dir, held);
            return held;
        }
        const offset = highest + 1;
        const resolving = (async (): Promise<Watch | undefined> => {
            const checkout = await checkoutIdentity(dir);
            if (checkout === undefined) {
                return undefined;
            }
            link.tell({ kind: "watch", checkout: { dir, gitDir: checkout.gitDir, commonDir: await commonDirOf(checkout.gitDir) } });
            return { gitDir: checkout.gitDir, identity: checkout.identity, offset };
        })();
        watched.set(dir, resolving);
        for (const [oldest] of watched) {
            if (watched.size <= MAX_WATCHED) {
                break;
            }
            watched.delete(oldest);
            link.tell({ kind: "unwatch", dir: oldest });
        }
        return resolving;
    };

    // Every generation asked within one turn of the loop rides one sync.
    const ask = (dir: string): Promise<number | null> => {
        if (batch === undefined) {
            const dirs: string[] = [];
            const answer = Promise.resolve().then(() => {
                batch = undefined;
                return link.sync(dirs);
            });
            batch = { dirs, answer };
        }
        const { dirs, answer } = batch;
        const at = dirs.push(dir) - 1;
        return answer.then((generations) => generations[at] ?? null);
    };

    return {
        // The identity is read beside the sync rather than before it, so every generation asked in one turn still rides
        // one sync. A caller that finds the checkout replaced gets no count, and the next one watches what stands there.
        generation: async (dir) => {
            const held = watch(dir);
            const kept = await held;
            if (kept === undefined) {
                return undefined;
            }
            const [count, same] = await Promise.all([ask(dir), sameCheckoutIdentity(dir, kept)]);
            if (!same) {
                release(dir, held);
                return undefined;
            }
            if (count === null) {
                return undefined;
            }
            const generation = kept.offset + count;
            highest = Math.max(highest, generation);
            return generation;
        },
    };
};

interface Reading {
    readonly generation: number;
    readonly taken: number;
    // How long it is served on the count alone, moved on a MAX_AGE_MS each time the feed is found to see every write; and
    // the end of the longest age any of its readers gave.
    trusted: number;
    until: number;
    // A politeGit run not answered yet, which may be parked behind the bulk cap: no interactive asker waits for it.
    parked: boolean;
    readonly value: Promise<unknown>;
}

const readings = new Map<string, Reading>();
let feed: CheckoutFeed | undefined;

// A reading past its age is never served again, and its key (a conversation's checkout, a base commit, a list of paths)
// may never be asked for again either: they went on being held, change lists and all, until the daemon stopped
// (2026-12-22). Looked through at most once per SWEEP_MS, on a new reading.
const SWEEP_MS = 60_000;
let swept = 0;
const sweepReadings = (now: number): void => {
    if (now - swept < SWEEP_MS) {
        return;
    }
    swept = now;
    for (const [key, reading] of readings) {
        if (now >= reading.until) {
            readings.delete(key);
        }
    }
};

// The generation each checkout was last found at, and since when: a write that began after `since` moves it past that
// number. Every asker's look is kept, so a turn's first command has the one its start took (settle-checkouts.ts).
interface Standing {
    readonly generation: number;
    readonly since: number;
    // Until when the feed is taken to see every write there, asked again once a MAX_AGE_MS.
    trusted: number;
}
// The least recently asked is let go past what netd watches at once: nothing is known of a checkout it has let go.
const standings = new Map<string, Standing>();

const standingOf = async (dir: string): Promise<Standing | undefined> => {
    const generation = await feed?.generation(dir);
    const before = standings.get(dir);
    standings.delete(dir);
    if (generation === undefined) {
        return undefined;
    }
    // Timed after the answer: what was written while it was asked may be counted in it already.
    const standing = before?.generation === generation ? before : { generation, since: Date.now(), trusted: before?.trusted ?? 0 };
    standings.set(dir, standing);
    const [oldest] = standings.keys();
    if (standings.size > MAX_WATCHED && oldest !== undefined) {
        standings.delete(oldest);
    }
    return standing;
};

// The daemon behind netd names its feed at boot; without one (a test, a tool) every read goes to git.
export const useCheckoutFeed = (next: CheckoutFeed | undefined): void => {
    feed = next;
    readings.clear();
    standings.clear();
};

// The generation of the checkout at `dir`, or undefined where nothing counts it.
export const checkoutGeneration = async (dir: string): Promise<number | undefined> => (await standingOf(dir))?.generation;

// Whether nothing a `git status` of the checkout at `dir` reads was written since `since`. Only ever said where the count
// shows it: a checkout nothing counts, one last asked about after `since`, and one that could have been written unseen
// (whole-sight.ts) are all a no.
export const stoodStillSince = async (dir: string, since: number): Promise<boolean> => {
    const standing = await standingOf(dir);
    if (standing === undefined || standing.since >= since) {
        return false;
    }
    const now = Date.now();
    if (now >= standing.trusted && (await seesEveryWrite(dir))) {
        standing.trusted = now + MAX_AGE_MS;
    }
    return now < standing.trusted;
};

// For a reader of nothing but what `git status` reads, which is what netd counts: the longer age it may ask for. Scans of
// the Changes panel come about a minute apart, as commands of one turn do, so at the usual age each read every checkout
// again, a status apiece for a dozen nothing had touched (2026-12-22).
export const STATUS_AGE_MS = 10 * 60_000;

// Reads `read` once per generation of `dir`'s checkout, for `kind` of reading; readers asking at one generation share
// it. Only the daemon's own runners are kept: a caller with a runner of its own (a test double, a private index) reads
// afresh. `maxAgeMs` past the usual minute is given where nothing can change unseen (MAX_AGE_MS). Each asker's own age
// counts: one reading serves both a reader that takes it ten minutes old and one that takes it a minute old.
export const readOnFeed = async <T>(kind: string, dir: string, git: GitRunner, read: () => Promise<T>, maxAgeMs: number = MAX_AGE_MS): Promise<T> => {
    const generation = git !== defaultGit && git !== politeGit ? undefined : await checkoutGeneration(dir);
    if (generation === undefined) {
        return read();
    }
    const key = `${kind}\u0000${dir}`;
    const held = readings.get(key);
    const now = Date.now();
    if (held !== undefined && held.generation === generation && now - held.taken < maxAgeMs && !(held.parked && git === defaultGit)) {
        held.until = Math.max(held.until, held.taken + maxAgeMs);
        if (now >= held.trusted && (await seesEveryWrite(dir))) {
            held.trusted = now + MAX_AGE_MS;
        }
        if (now < held.trusted) {
            return structuredClone((await held.value) as T);
        }
    }
    const value = read();
    sweepReadings(now);
    const reading: Reading = { generation, taken: now, trusted: now + MAX_AGE_MS, until: now + maxAgeMs, parked: git === politeGit, value };
    readings.set(key, reading);
    try {
        const taken = await value;
        reading.parked = false;
        return structuredClone(taken);
    } catch (error) {
        // A failed reading is not kept: the next asker reads again.
        if (readings.get(key) === reading) {
            readings.delete(key);
        }
        throw error;
    }
};
