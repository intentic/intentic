import { readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { opt } from "../opt.js";
import { readPids } from "../seams/session-processes.js";

/* WHO HAS THE STATE OPEN. A restore rewrites files an app may be running on: a browser holding its profile's databases
 * would keep writing through the handles it has, over what was restored, or crash on files changed under it. So a
 * restore first asks the kernel which processes hold a file, or their working directory, under a root it would rewrite,
 * and refuses while any does. Every app in the sandbox (an on-screen browser, a Flatpak app, the daemon's own browsers)
 * is a process in this container, so /proc sees them all; the daemon itself is left out. */

export interface ProcessFiles {
    readonly pid: number;
    readonly command: string;
    // Paths the process holds open, its working directory among them.
    readonly paths: readonly string[];
    readonly cwd?: string;
}

export interface Holder {
    readonly pid: number;
    readonly command: string;
    readonly path: string;
}

// One line per process: the first path it holds that a restore would rewrite (`rewrites`, which knows the roots and
// what they leave out: an agent tool's database under ~/.local/share holds nothing up).
export const holdersOf = (processes: readonly ProcessFiles[], rewrites: (path: string) => boolean): Holder[] =>
    processes.flatMap((process) => {
        const path = process.paths.find(rewrites);
        return path === undefined ? [] : [{ pid: process.pid, command: process.command, path }];
    });

const linksOf = async (dir: string): Promise<string[]> => {
    // a process that exits while it is read, or whose descriptors are not ours to read, holds nothing here.
    const names = await readdir(dir).catch((): string[] => []);
    // a descriptor closed between the listing and its readlink holds nothing either.
    const targets = await Promise.all(names.map((name) => readlink(join(dir, name)).catch(() => undefined)));
    return targets.filter((target): target is string => target?.startsWith("/") === true);
};

// Every process's open files from /proc, but `self`'s. A process that exits mid-read just has fewer paths.
export const readOpenFiles = async (self: number = process.pid, proc = "/proc"): Promise<ProcessFiles[]> => {
    const pids = (await readPids(proc)).filter((pid) => pid !== self);
    const read = await Promise.all(
        pids.map(async (pid): Promise<ProcessFiles> => {
            const base = join(proc, String(pid));
            const [command, cwd, fds] = await Promise.all([
                readFile(join(base, "comm"), "utf8").then(
                    (text) => text.trim(),
                    () => "?",
                ),
                // a process gone by now has no working directory to hold a restore up.
                readlink(join(base, "cwd")).catch(() => undefined),
                linksOf(join(base, "fd")),
            ]);
            return { pid, command, paths: cwd === undefined ? fds : [cwd, ...fds], ...opt("cwd", cwd) };
        }),
    );
    return read.filter((entry) => entry.paths.length > 0);
};
