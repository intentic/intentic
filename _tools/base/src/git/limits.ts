import { AsyncLocalStorage } from "node:async_hooks";

// How long a git may run before the runner ends it. A git that hangs (a stale network mount, a lock helper that waits
// for a terminal, a filter that never answers) otherwise holds whatever waits for it for good: a boot, a request, a
// bulk slot. The limits are for a hang alone. Of 117,000 slow gits measured on one busy sandbox (2026-12, load up to 175
// on 8 cores) the slowest read took 107 s and the slowest write 111 s; a read gets sixteen times that, and a write, which
// may check out a large LFS tree or hash a dataset, two hours.
const READ_LIMIT_MS = 30 * 60_000;
const WRITE_LIMIT_MS = 2 * 60 * 60_000;

// How long these take is set by a network or by a repository's whole history, not by a limit anyone could choose.
const UNLIMITED: ReadonlySet<string> = new Set([
    "clone",
    "fetch",
    "pull",
    "push",
    "submodule",
    "lfs",
    "gc",
    "maintenance",
    "repack",
    "prune",
    "fsck",
    "bundle",
    "pack-objects",
    "index-pack",
    "multi-pack-index",
    "commit-graph",
]);

/** Milliseconds a git of this verb may run, or undefined for one with no limit. */
export const gitLimitMs = (verb: string, readOnly: boolean): number | undefined => {
    if (UNLIMITED.has(verb)) {
        return undefined;
    }
    return readOnly ? READ_LIMIT_MS : WRITE_LIMIT_MS;
};

/** What bounds every command started inside a piece of work, on top of the command's own limit. */
export interface CommandBounds {
    // Ends the commands running when it aborts, and starts no more.
    readonly signal?: AbortSignal;
    // The longest any of them may run; a command with a shorter limit of its own keeps it, one with none keeps none.
    readonly limitMs?: number;
}

const scope = new AsyncLocalStorage<() => CommandBounds | undefined>();

/**
 * Bounds every git and forked command `run` starts, however deep. `bounds` is asked as each command starts, because a
 * watcher or a timer armed inside `run` outlives it and must not stay bound to work that is over.
 */
export const withCommandBounds = <T>(bounds: () => CommandBounds | undefined, run: () => T): T => scope.run(bounds, run);

export const commandBounds = (): CommandBounds | undefined => scope.getStore()?.();
