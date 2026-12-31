import { chmod, cp, lstat, mkdir, mkdtemp, readdir, rename, rm, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapPool, within } from "@intentic/base/async";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { sizeLabel } from "@intentic/base/format";
import type { RestartAction } from "@intentic/sandbox-contract/schemas/restart-intent";
import type { Logger } from "pino";
import { tmpSweepAgeOf } from "../reaping/scratch-sweep.js";

// THE AGENTS' SCRATCH, OVER A REPLACED CONTAINER. A turn the restart cuts is picked up at the next boot, and so are the
// conversations waiting on an allowance, but the notes, scripts and measurements they keep in /tmp went with the container.
// 2026-12-25: seven rebuilds in four days, each stopped gracefully with its intent on file, and each emptied /tmp. Of the
// 268 entries there that day 263 were at most 32 MB, 111 MB together; the other five were build trees of up to 5 GB.
// So the stop copies the small, recent ones to the history volume and the next boot puts them back. What is copied is
// only ever a second copy: a stop cut short loses what it had not reached, as every entry was lost before.

// Whole and out of the way until complete, so a copy the exit cut short is never taken for an entry.
const PARTIAL = ".partial";

export const ENTRY_MAX_BYTES = 32 * 1024 ** 2;
const ENTRY_MAX_FILES = 5_000;
const TOTAL_MAX_BYTES = 256 * 1024 ** 2;
const UNTOUCHED_MS = 7 * 24 * 3_600_000;
// Run beside the teardown and inside the ten seconds that may take (daemon-stop.ts), so the longest stop is no longer.
const CARRY_DEADLINE_MS = 8_000;
const AT_ONCE = 4;

// The actions of a restart intent that end in another container; a `restart` or a `stop` keeps this one and its /tmp.
const REPLACES_CONTAINER: ReadonlySet<string> = new Set<RestartAction>(["update", "swap", "reshape", "recreate", "rebuild"]);

// What programs keep in /tmp for one run of theirs: the daemon's own directories (some hold a key or unmasked text),
// sockets' homes, browser profiles and caches. The next run makes its own, and an old one there would only mislead it.
const OF_ONE_RUN = ["intentic", "privacy-read-", "tmux-", "ssh-", "browser-windows-", "node-compile-cache"];

export const isScratch = (name: string): boolean => !name.startsWith(".") && tmpSweepAgeOf(name) === undefined && !OF_ONE_RUN.some((prefix) => name.startsWith(prefix));

const carriedDir = (historyRoot: string): string => join(historyRoot, "cache/carried-scratch");

interface Weighed {
    readonly name: string;
    readonly bytes: number;
    // The newest file's mtime: a directory's own stands still while a file in it is rewritten.
    readonly touchedAt: number;
}

// What the entry holds, or undefined for one that stays behind: too large, no file in it, or not this daemon's user's,
// whose files another user could swap for a link while they are copied.
const weigh = async (tmp: string, name: string): Promise<Weighed | undefined> => {
    const uid = process.getuid?.();
    const pending = [join(tmp, name)];
    let bytes = 0;
    let files = 0;
    let touchedAt = 0;
    for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
        const stats = await lstat(path);
        if (stats.uid !== uid) {
            return undefined;
        }
        if (stats.isDirectory()) {
            const at = path;
            pending.push(...(await readdir(path)).map((child) => join(at, child)));
        } else if (stats.isFile()) {
            bytes += stats.size;
            files += 1;
            touchedAt = Math.max(touchedAt, stats.mtimeMs);
        }
        if (bytes > ENTRY_MAX_BYTES || files + pending.length > ENTRY_MAX_FILES) {
            return undefined;
        }
    }
    return files === 0 ? undefined : { name, bytes, touchedAt };
};

// Links as they are, never what they point at; a socket or a pipe means nothing without the process behind it.
const copyWhole = (from: string, to: string): Promise<void> =>
    cp(from, to, {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        filter: async (source) => {
            // A file a dying command removed since the listing is no reason to lose the rest of its directory.
            const stats = await lstat(source).catch(undefinedIfMissing);
            return stats !== undefined && (stats.isFile() || stats.isDirectory() || stats.isSymbolicLink());
        },
    });

const missing = async (path: string): Promise<boolean> => (await lstat(path).catch(undefinedIfMissing)) === undefined;

// The recent scratch that fits, newest first: what a cut turn was working with goes over before last week's.
const chooseScratch = async (tmp: string, now: number, late: () => boolean): Promise<Weighed[]> => {
    const found: Weighed[] = [];
    await mapPool((await readdir(tmp)).filter(isScratch), AT_ONCE, async (name) => {
        // an entry its owner removed or closed while it was weighed is not one to carry
        const entry = late() ? undefined : await weigh(tmp, name).catch(() => undefined);
        if (entry !== undefined && now - entry.touchedAt <= UNTOUCHED_MS) {
            found.push(entry);
        }
    });
    let room = TOTAL_MAX_BYTES;
    return found
        .toSorted((a, b) => b.touchedAt - a.touchedAt)
        .filter((entry) => {
            const fits = entry.bytes <= room;
            room -= fits ? entry.bytes : 0;
            return fits;
        });
};

type ScratchLogger = Pick<Logger, "info" | "warn">;

export interface CarryOptions {
    readonly tmp?: string;
    readonly now?: number;
    readonly deadlineMs?: number;
}

/**
 * At a stop whose intent (`action`) replaces the container: copies the agents' small, recent scratch out of /tmp, newest
 * first, until it is all over or the deadline passes. Never throws, since an exit follows it whatever happened.
 */
export const carryScratch = async (historyRoot: string, action: string | undefined, logger: ScratchLogger, options: CarryOptions = {}): Promise<void> => {
    if (historyRoot === "" || action === undefined || !REPLACES_CONTAINER.has(action)) {
        return;
    }
    const { tmp = tmpdir(), now = Date.now(), deadlineMs = CARRY_DEADLINE_MS } = options;
    const dir = carriedDir(historyRoot);
    const startedAt = performance.now();
    const late = (): boolean => performance.now() - startedAt >= deadlineMs;
    const carried: Weighed[] = [];
    const carryOne = async (entry: Weighed): Promise<void> => {
        if (late()) {
            return;
        }
        try {
            await copyWhole(join(tmp, entry.name), join(dir, PARTIAL, entry.name));
            // One a boot that never got as far as putting it back left here: this one is newer.
            await rm(join(dir, entry.name), { recursive: true, force: true });
            await rename(join(dir, PARTIAL, entry.name), join(dir, entry.name));
            carried.push(entry);
        } catch (error) {
            logger.warn({ reason: errorMessage(error), entry: entry.name }, "shutdown: one entry of /tmp could not be carried over");
        }
    };
    const carryAll = async (): Promise<void> => {
        const volume = await statfs(historyRoot);
        // A volume this close to full is worth more to the state on it than to scratch.
        if (volume.bavail * volume.bsize < 4 * TOTAL_MAX_BYTES) {
            return;
        }
        await rm(join(dir, PARTIAL), { recursive: true, force: true });
        await mkdir(join(dir, PARTIAL), { recursive: true });
        await chmod(dir, 0o700);
        await mapPool(await chooseScratch(tmp, now, late), AT_ONCE, carryOne);
    };
    try {
        await within(carryAll(), deadlineMs, undefined);
        const bytes = carried.reduce((sum, entry) => sum + entry.bytes, 0);
        const ms = Math.round(performance.now() - startedAt);
        logger.info({ carried: carried.length, bytes, ms }, `shutdown: carried ${carried.length} entries of /tmp (${sizeLabel(bytes)}) over to the next container`);
    } catch (error) {
        logger.warn({ reason: errorMessage(error) }, "shutdown: /tmp could not be carried over");
    }
};

let putBack = 0;

/** How many entries of /tmp this boot put back; 0 on a boot that found none carried. */
export const scratchPutBack = (): number => putBack;

/**
 * At boot, before a cut turn resumes: puts back each carried entry /tmp no longer has, and removes the carried copies.
 * One /tmp still has was never lost (the container was kept after all), or is back already, so a boot that dies half way
 * leaves the rest to the next one. Never throws.
 */
export const putScratchBack = async (historyRoot: string, logger: ScratchLogger, tmp: string = tmpdir()): Promise<void> => {
    putBack = 0;
    if (historyRoot === "") {
        return;
    }
    const dir = carriedDir(historyRoot);
    let staging: string | undefined;
    try {
        const carried = (await readdir(dir).catch(undefinedIfMissing))?.filter((name) => name !== PARTIAL);
        if (carried === undefined) {
            return;
        }
        const stage = await mkdtemp(join(tmp, ".intentic-carried-"));
        staging = stage;
        await mapPool(carried, AT_ONCE, async (name) => {
            try {
                if (await missing(join(tmp, name))) {
                    await copyWhole(join(dir, name), join(stage, name));
                    // Asked again: a long copy may end after the daemon went on without it, and what was made at that name since
                    // is newer.
                    if (await missing(join(tmp, name))) {
                        await rename(join(stage, name), join(tmp, name));
                        putBack += 1;
                    }
                }
            } catch (error) {
                logger.warn({ reason: errorMessage(error), entry: name }, "boot: one carried entry of /tmp could not be put back");
            }
        });
        await rm(dir, { recursive: true, force: true });
        logger.info({ putBack, carried: carried.length }, `boot: put ${putBack} of ${carried.length} carried entries back in /tmp`);
    } catch (error) {
        logger.warn({ reason: errorMessage(error) }, "boot: the carried entries of /tmp could not be put back");
    } finally {
        if (staging !== undefined) {
            await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        }
    }
};
