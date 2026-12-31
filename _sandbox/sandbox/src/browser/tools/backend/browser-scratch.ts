import { mkdir, mkdtemp, readdir, readlink, rm, stat } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";

// What the agents' browsers keep under /tmp and who clears it: this daemon's own directory of browser configs, the ones
// dead daemons left, and the in-memory profile (`--isolated`) of a Chromium that was killed, which Playwright removes
// only when it closes one itself.

// Private per daemon (mkdtemp, 0700, random suffix): a shared /tmp dir would let another user plant a config.
const CONFIG_PREFIX = "intentic-browser-mcp-";
// Playwright's own name for the profile directory of a browser launched without one.
const PROFILE_PREFIX = "playwright_chromiumdev_profile-";

// Nothing deletes a config when its Chromium dies; swept on the way in to keep only turns still in flight.
const STALE_CONFIG_MS = 6 * 3_600_000;
// How often what other processes left is looked for: finding it reads all of /tmp, which holds every tool's scratch
// (93,000 entries in one sandbox, 2026-12-22), and nothing there goes stale in less than hours.
const LEFTOVERS_EVERY_MS = 3_600_000;

const DIR_RECHECK_MS = 5 * 60_000;

let configDir: string | undefined;
let making: Promise<string> | undefined;
let verifiedAt = 0;

/** This daemon's directory of browser configs, made on first use: importing this module leaves nothing in /tmp. */
export const browserConfigDir = async (): Promise<string> => {
    const fresh = making === undefined;
    making ??= mkdtemp(join(tmpdir(), CONFIG_PREFIX));
    try {
        configDir = await making;
    } catch (error) {
        // A full or read-only /tmp: the next config tries again.
        making = undefined;
        throw error;
    }
    const now = Date.now();
    if (fresh) {
        verifiedAt = now;
        return configDir;
    }
    // Another daemon's sweep takes a directory nothing was written to for hours; re-verify periodically, not on every read.
    if (now - verifiedAt >= DIR_RECHECK_MS) {
        await mkdir(configDir, { recursive: true, mode: 0o700 });
        verifiedAt = now;
    }
    return configDir;
};

// Newest mtime a directory holds, or its own when empty, so an unwritten directory still reads as old eventually.
const freshestMs = async (dir: string): Promise<number> => {
    const own = await stat(dir).catch(undefinedIfMissing);
    if (own === undefined) {
        return 0;
    }
    const names = (await readdir(dir).catch(undefinedIfMissing)) ?? [];
    const stats = await Promise.all(names.map((name) => stat(join(dir, name)).catch(undefinedIfMissing)));
    return Math.max(own.mtimeMs, ...stats.map((entry) => entry?.mtimeMs ?? 0));
};

// A process of another user's answers EPERM: it is there.
const processAlive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return errnoCode(error) === "EPERM";
    }
};

// Whether the Chromium that had this profile is gone: it names itself in the profile's SingletonLock, `<host>-<pid>`. One
// that names nobody (a headless shell takes no lock) is left alone, since nothing says whether it runs.
const profileLeft = async (dir: string): Promise<boolean> => {
    // no lock to read is a profile that names no owner, which is left.
    const owner = await readlink(join(dir, "SingletonLock")).catch(() => undefined);
    const at = owner?.lastIndexOf("-") ?? -1;
    if (owner === undefined || owner.slice(0, at) !== hostname()) {
        return false;
    }
    const pid = Number(owner.slice(at + 1));
    return Number.isInteger(pid) && pid > 0 && !processAlive(pid);
};

/** Removes what dead daemons and killed browsers left in `tmp`; `keep` is this daemon's own directory. */
export const sweepLeftovers = async (now: number, tmp: string = tmpdir(), keep: string | undefined = configDir): Promise<void> => {
    const names = await readdir(tmp);
    const matching = names.filter((name) => name.startsWith(CONFIG_PREFIX) || name.startsWith(PROFILE_PREFIX));
    await Promise.all(
        matching.map(async (name) => {
            const dir = join(tmp, name);
            const left = name.startsWith(CONFIG_PREFIX)
                ? dir !== keep && (await freshestMs(dir)) <= now - STALE_CONFIG_MS
                : await profileLeft(dir);
            if (left) {
                await rm(dir, { recursive: true, force: true });
            }
        }),
    );
};

let leftoversSweptAt = Number.NEGATIVE_INFINITY;

/**
 * Clears what browsers left, on the way into a turn: this daemon's own expired configs each time, and at most once an
 * hour what others left, which the turn does not wait for.
 */
export const sweepBrowserScratch = async (now: number): Promise<void> => {
    if (now - leftoversSweptAt >= LEFTOVERS_EVERY_MS) {
        leftoversSweptAt = now;
        // a leftover that would not go is met again at the next sweep.
        void sweepLeftovers(now).catch(() => undefined);
    }
    const dir = configDir;
    if (dir === undefined) {
        return;
    }
    const entries = (await readdir(dir).catch(undefinedIfMissing)) ?? [];
    await Promise.all(
        entries.map(async (name) => {
            const path = join(dir, name);
            const stats = await stat(path).catch(undefinedIfMissing);
            if (stats !== undefined && stats.mtimeMs <= now - STALE_CONFIG_MS) {
                await rm(path, { force: true });
            }
        }),
    );
};
