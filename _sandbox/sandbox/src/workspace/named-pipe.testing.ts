import { execFileSync } from "node:child_process";
import { closeSync, constants, openSync } from "node:fs";
import { sleep } from "@intentic/base/async";

/** A named pipe at `path`, which nothing writes to. */
export const makePipe = (path: string): string => {
    execFileSync("mkfifo", [path]);
    return path;
};

// Long past any answer from a small tree on disk, short enough that a wait fails its own test and not the suite's clock.
const WAITED_MS = 2_000;

/**
 * What `asked` answers, or "still waiting" where it opened one of `pipes` plainly: that open waits for a writer for good,
 * and holds a thread of the process's file I/O with it. The waits are let go of either way, by a writer that comes and
 * goes, opened here since they may hold every thread.
 */
export const unlessWaitingOn = async <T>(pipes: readonly string[], asked: Promise<T>): Promise<T | "still waiting"> => {
    try {
        return await Promise.race([asked, sleep(WAITED_MS).then(() => "still waiting" as const)]);
    } finally {
        for (const pipe of pipes) {
            closeSync(openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK));
        }
    }
};
