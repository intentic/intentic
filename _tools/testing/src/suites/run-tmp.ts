import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

// One temp directory per `suites` run, handed to every test as TMPDIR and removed with the run. Hundreds of suites make
// their fixtures with mkdtemp and never remove them, and a killed one could not: on 2026-12-22 a sandbox's /tmp held
// 93,220 entries less than a day old, nearly all of them test leftovers.

// Eight characters, since every path a test makes goes on from here: a unix socket's whole path has about 104 bytes, and
// some suites check a path where it is shown cut to a line's length. So the run's process is named in a file inside.
const PREFIX = "st";
// What mkdtemp puts after a prefix.
const SUFFIX = /^[A-Za-z0-9]{6}$/u;
const OWNER_FILE = ".suites-pid";

// How long a directory whose owner is gone stands untouched before a later run takes it. The pid says gone at once; the
// wait is for a run in a pid namespace of its own that shares this temp directory, whose pid reads as gone from here.
const ORPHAN_MS = 60 * 60_000;

const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        // EPERM is somebody else's live process; only ESRCH says there is none.
        return (error as NodeJS.ErrnoException).code !== "ESRCH";
    }
};

// Whether something is mounted at or under `dir`, as this process sees it: a removal would reach through a bind mount a
// test left standing and empty what it shows. /proc's table escapes a space as \040; no path of ours holds one.
const holdsMount = (dir: string, mountinfo: string): boolean => {
    let table: string;
    try {
        table = readFileSync(mountinfo, "utf8");
    } catch {
        // allow(silent-catch): no /proc (macOS, Windows) is a system whose tests mount nothing
        return false;
    }
    return table.split("\n").some((line) => {
        const at = line.split(" ")[4];
        return at !== undefined && (at === dir || at.startsWith(`${dir}${sep}`));
    });
};

/** The run's own temp directory, gone with everything in it; false where it had to be left (a mount, a refused removal). */
export const removeRunTmp = (dir: string, mountinfo = "/proc/self/mountinfo"): boolean => {
    if (holdsMount(dir, mountinfo)) {
        return false;
    }
    try {
        // Retried: a test process told to stop a moment ago may still be writing.
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        return true;
    } catch {
        // allow(silent-catch): leftovers are the next run's to sweep, never this run's verdict
        return false;
    }
};

// The process whose run made `dir`; undefined for a directory of that shape no run made, which is somebody else's.
const ownerOf = (dir: string): number | undefined => {
    try {
        const pid = Number(readFileSync(join(dir, OWNER_FILE), "utf8"));
        return Number.isInteger(pid) && pid > 0 ? pid : undefined;
    } catch {
        // allow(silent-catch): no such file, or not a directory: not a run's
        return undefined;
    }
};

// What runs killed outright left behind under one prefix.
const sweepOrphans = (parent: string, prefix: string, now: number): void => {
    for (const name of readdirSync(parent)) {
        const dir = join(parent, name);
        const owner = name.startsWith(prefix) && SUFFIX.test(name.slice(prefix.length)) ? ownerOf(dir) : undefined;
        if (owner === undefined || alive(owner)) {
            continue;
        }
        const touched = statSync(dir, { throwIfNoEntry: false })?.mtimeMs;
        if (touched !== undefined && now - touched > ORPHAN_MS) {
            removeRunTmp(dir);
        }
    }
};

/**
 * `mkdtemp` for a test that has to make its fixture outside the run's temp directory (on the history volume, where a
 * mount or a rename needs it): named for this process, after sweeping those under the same prefix whose process was killed
 * before it could remove them. The test still removes its own.
 */
export const makeOwnedDir = (parent: string, prefix: string, now = Date.now()): string => {
    sweepOrphans(parent, prefix, now);
    const dir = mkdtempSync(join(parent, prefix));
    writeFileSync(join(dir, OWNER_FILE), String(process.pid));
    return dir;
};

/** Makes this run's temp directory, after sweeping what runs that were killed outright left in `parent`. */
export const makeRunTmp = (parent: string = tmpdir(), now = Date.now()): string => makeOwnedDir(parent, PREFIX, now);

/** The variables every runtime reads its temp directory from: POSIX's own, then the two Windows reads. */
export const tmpEnv = (dir: string): Record<string, string> => ({ TMPDIR: dir, TMP: dir, TEMP: dir });
