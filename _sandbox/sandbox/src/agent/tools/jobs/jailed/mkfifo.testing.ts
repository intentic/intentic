import { spawnSync } from "node:child_process";

/** A named pipe at `path`; node has no call for one. */
export const mkfifoSync = (path: string): void => {
    const made = spawnSync("mkfifo", [path], { encoding: "utf8" });
    if (made.status !== 0) {
        throw new Error(`mkfifo ${path}: ${made.stderr}`);
    }
};
