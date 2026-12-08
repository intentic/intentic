import { type FSWatcher, watch } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/* THE SESSION RECORDS, WATCHED (2026-12-07). The history list and its phrase index read the Claude SDK's session records
   (`<config>/projects/<project>/<session>.jsonl`), which another program (a Claude Code the owner runs in a terminal)
   appends to without a word to this daemon. The search backfill used to list them every ten minutes, a `git worktree
   list` each time, whether or not anything had moved; now it is told when they move. Two levels, each non-recursive: the
   projects folder (a project's folder made) and every project's folder (a record written or grown), the only places
   the SDK's listing reads. A projects folder not made yet (no session has run) is waited for at the nearest folder
   above it that exists. */

// Where the SDK keeps them: Claude Code's user config directory (CLAUDE_CONFIG_DIR, else ~/.claude), as it reads it. In
// a container ~/.claude/projects links the shared store (session-store.ts linkClaudeState), and the watch follows it.
const sessionRecordsDir = (): string => join(process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"), "projects");

const isDirectory = async (path: string): Promise<boolean> =>
    stat(path).then(
        (stats) => stats.isDirectory(),
        () => false,
    );

/** Calls `changed` whenever a session record is written under `projectsDir`; answers the stop. */
export const watchSessionRecords = (projectsDir: string, changed: () => void): (() => void) => {
    const watchers = new Map<string, FSWatcher>();
    // The folders above a projects folder not made yet, let go once it is.
    const waiting = new Set<string>();
    let closed = false;
    const add = (dir: string, heard: (name: string | null) => void): void => {
        if (closed || watchers.has(dir)) {
            return;
        }
        try {
            const watcher = watch(dir, { persistent: false }, (_event, name) => heard(name));
            // A folder removed ends its watch; it is watched again if it comes back through its parent's event.
            watcher.on("error", () => {
                watcher.close();
                watchers.delete(dir);
            });
            watchers.set(dir, watcher);
        } catch {
            // allow(silent-catch): gone before it could be watched, which its parent's next event says if it comes back
        }
    };
    const watchProject = async (dir: string): Promise<void> => {
        if (await isDirectory(dir)) {
            add(dir, () => changed());
        }
    };
    const arm = async (): Promise<void> => {
        if (closed) {
            return;
        }
        if (await isDirectory(projectsDir)) {
            for (const dir of waiting) {
                watchers.get(dir)?.close();
                watchers.delete(dir);
            }
            waiting.clear();
            add(projectsDir, (name) => {
                changed();
                if (name !== null) {
                    void watchProject(join(projectsDir, name));
                }
            });
            // allow(silent-catch): a projects folder that cannot be listed is still watched, and each project's folder is from its next event.
            const entries = await readdir(projectsDir, { withFileTypes: true }).catch(() => []);
            await Promise.all(entries.filter((entry) => entry.isDirectory()).map((entry) => watchProject(join(projectsDir, entry.name))));
            return;
        }
        for (let child = projectsDir, dir = dirname(child); ; child = dir, dir = dirname(dir)) {
            if (await isDirectory(dir)) {
                waiting.add(dir);
                add(dir, () => void arm());
                // The next directory may have appeared before the watch took hold, while deeper ones are still missing.
                if (await isDirectory(child)) {
                    await arm();
                }
                return;
            }
            if (dirname(dir) === dir) {
                return;
            }
        }
    };
    void arm();
    return () => {
        closed = true;
        for (const watcher of watchers.values()) {
            watcher.close();
        }
        watchers.clear();
    };
};

export interface AtMostEvery {
    // Something moved: a run is owed.
    readonly due: () => void;
    readonly stop: () => void;
}

/**
 * Runs `run` when told it is due, at once when its last run was `floorMs` ago or more, else once that much has passed
 * since; a burst of tells is one run, and nothing is armed while nothing is told. `ranAt` is when it last ran before
 * this was made.
 */
export const atMostEvery = (floorMs: number, run: () => void, ranAt = Date.now()): AtMostEvery => {
    let last = ranAt;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fire = (): void => {
        timer = undefined;
        last = Date.now();
        run();
    };
    return {
        due: () => {
            if (timer !== undefined) {
                return;
            }
            const wait = last + floorMs - Date.now();
            if (wait <= 0) {
                fire();
                return;
            }
            timer = setTimeout(fire, wait);
            timer.unref();
        },
        stop: () => clearTimeout(timer),
    };
};

// How soon after a pass the next may run: a record that grew is searchable within this.
const BACKFILL_FLOOR_MS = 10 * 60_000;

/**
 * The phrase index's backfill run again when what is not indexed as it is written moves: the session records another
 * program appends to (their watch), or an index write that failed (`onBehind`). No sooner than ten minutes after the last
 * pass, the boot's counting as one; nothing runs while nothing moves. Answers the stop.
 */
export const backfillWhenBehind = (
    backfill: () => void,
    onBehind: ((listener: () => void) => () => void) | undefined,
    projectsDir = sessionRecordsDir(),
    floorMs = BACKFILL_FLOOR_MS,
): (() => void) => {
    const owed = atMostEvery(floorMs, backfill);
    const stops = [owed.stop, watchSessionRecords(projectsDir, owed.due), onBehind?.(owed.due)];
    return () => {
        for (const stop of stops) {
            stop?.();
        }
    };
};
