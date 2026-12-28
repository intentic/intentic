import { lstat, readdir, readlink, statfs } from "node:fs/promises";
import { basename, join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { Logger } from "pino";
import { spawnAs } from "../../../workload/workload-class.js";
import { ENTRY_MAX_BYTES, isScratch } from "../../boot/restarts/carried-scratch.js";
import { readText } from "../cgroup.js";
import { listPids } from "../process-scan.js";
import type { PressureRelief } from "./disk-pressure.js";

// THE AGENTS' BIG SCRATCH IN /tmp, ONCE NOBODY USES IT (2026-12-28). One sandbox's /tmp held 84 GB fifteen hours after its
// container was made, on a disk shared with every other sandbox of the computer: compiler caches, build trees and frame
// dumps, a folder per conversation, 27 GB of it untouched for hours and much of that by conversations already landed. The
// sweeps beside this one know a name (boot/reaping/scratch-sweep.ts) or Cargo's own tag (tmp-cargo-targets.ts) and took
// none of it; it went only when an update replaced the container, by when the disk image under the engine had grown to fit.
//
// WHOSE IT IS CANNOT BE SAID: every turn writes to the shared /tmp as the same user. What can be said for certain is that
// nothing in an entry was made or changed for a while and that no running process holds it, and that is the rule. Only an
// entry over ENTRY_MAX_BYTES goes: those are lost at every update already, so nobody can count on one lasting, while notes
// and scripts, which updates carry over, stay.

/** How long an entry must have been left alone on a disk with room. */
export const IDLE_SCRATCH_MS = 24 * 60 * 60_000;
/** The same on a short disk: longer than a turn leaves its scratch between two steps, shorter than a night. */
export const PRESSED_IDLE_MS = 4 * 60 * 60_000;

// Claude Code's own folder there, `claude-<uid>`: what its running tasks print, all conversations' in one entry.
const OF_A_RUNTIME = /^claude-\d+$/u;

const PROCS_AT_ONCE = 8;

export interface IdleScratchDeps {
    readonly root: string;
    readonly remove: (path: string) => Promise<void>;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now?: () => number;
    // Which of these entries of `root` a running process holds.
    readonly held?: (root: string, names: readonly string[]) => Promise<ReadonlySet<string>>;
}

export interface IdleScratch {
    readonly path: string;
    readonly bytes: number;
}

// A command's output at the command class's low CPU and IO priority: a /tmp of a million files is walked by a child, never
// on the daemon's own thread.
const output = (command: string, args: readonly string[]): Promise<{ readonly code: number; readonly stdout: string }> =>
    new Promise((resolve, reject) => {
        const child = spawnAs({ class: "command" }, command, args, { stdio: ["ignore", "pipe", "ignore"] });
        const chunks: Buffer[] = [];
        child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
        child.once("error", reject);
        child.once("close", (code) => resolve({ code: code ?? 1, stdout: Buffer.concat(chunks).toString("utf8") }));
    });

// The entries of `root` over the size, biggest first, that are scratch and this daemon's user's. A file that went while du
// was reading makes it exit 1 with the rest measured all the same.
const bigScratch = async (root: string): Promise<IdleScratch[]> => {
    const { stdout } = await output("du", ["-x", "-a", "-0", "--block-size=1", "--max-depth=1", `--threshold=${String(ENTRY_MAX_BYTES)}`, "--", root]);
    const uid = process.getuid?.();
    const found: IdleScratch[] = [];
    for (const line of stdout.split("\0")) {
        const tab = line.indexOf("\t");
        const path = line.slice(tab + 1);
        const name = basename(path);
        if (tab === -1 || path === root || !isScratch(name) || OF_A_RUNTIME.test(name)) {
            continue;
        }
        if ((await lstat(path).catch(undefinedIfMissing))?.uid === uid) {
            found.push({ path, bytes: Number(line.slice(0, tab)) });
        }
    }
    return found.toSorted((left, right) => right.bytes - left.bytes);
};

// Whether nothing in it was made or changed since. The change time counts as well: an unpacked archive's files carry the
// dates they were packed with. An answer find could not finish is no yes.
const untouchedSince = async (path: string, since: number): Promise<boolean> => {
    const at = `@${String(since / 1000)}`;
    const { code, stdout } = await output("find", [path, "(", "-newermt", at, "-o", "-newerct", at, ")", "-print", "-quit"]);
    return code === 0 && stdout === "";
};

/**
 * Which entries of `root` a running process holds: it stands in one, runs a program from it, has a file of it open, names
 * it on its command line or in its environment (a build waiting in the queue names its target only there), or has it
 * mounted, as a container does the folder it was given.
 */
export const heldScratch = async (root: string, names: readonly string[]): Promise<ReadonlySet<string>> => {
    const held = new Set<string>();
    const paths = names.map((name) => ({ name, path: join(root, name) }));
    const note = (text: string | undefined): void => {
        for (const { name, path } of paths) {
            if (text?.includes(path) === true) {
                held.add(name);
            }
        }
    };
    // Processes share a mount table with everything in their namespace, and one is long; each is read once.
    const tables = new Set<string>();
    await mapPool(await listPids(), PROCS_AT_ONCE, async (pid) => {
        const proc = `/proc/${String(pid)}`;
        // a process that exits meanwhile, or that this one may not look into, answers nothing
        const link = (path: string): Promise<string | undefined> => readlink(path).catch(() => undefined);
        for (const path of [`${proc}/cwd`, `${proc}/exe`]) {
            note(await link(path));
        }
        // as above
        for (const fd of await readdir(`${proc}/fd`).catch(() => [])) {
            note(await link(`${proc}/fd/${fd}`));
        }
        note(await readText(`${proc}/cmdline`));
        note(await readText(`${proc}/environ`));
        const table = await link(`${proc}/ns/mnt`);
        if (table !== undefined && !tables.has(table)) {
            tables.add(table);
            note(await readText(`${proc}/mountinfo`));
        }
    });
    return held;
};

/** Removes the big scratch left alone for `idleMs` that nothing running holds, biggest first, until `enough`. */
export const sweepIdleScratch = async (
    deps: IdleScratchDeps,
    idleMs: number,
    enough: () => Promise<boolean> = async () => false,
): Promise<readonly IdleScratch[]> => {
    const since = (deps.now ?? Date.now)() - idleMs;
    const idle: IdleScratch[] = [];
    for (const entry of await bigScratch(deps.root)) {
        if (await untouchedSince(entry.path, since)) {
            idle.push(entry);
        }
    }
    if (idle.length === 0) {
        return [];
    }
    const held = await (deps.held ?? heldScratch)(
        deps.root,
        idle.map((entry) => basename(entry.path)),
    );
    const removed: IdleScratch[] = [];
    for (const entry of idle) {
        if (held.has(basename(entry.path))) {
            continue;
        }
        if (await enough()) {
            break;
        }
        try {
            await deps.remove(entry.path);
            removed.push(entry);
        } catch (error) {
            deps.logger.warn({ err: error, path: entry.path }, "storage: could not remove idle scratch from /tmp; the next pass tries again");
        }
    }
    if (removed.length > 0) {
        deps.logger.info({ removed, bytes: removed.reduce((sum, { bytes }) => sum + bytes, 0) }, "storage: removed scratch nobody used from /tmp");
    }
    return removed;
};

// Whether two folders lie on one disk. A container's own layer is an overlay with a device number of its own, over the
// very disk a local engine keeps its volumes on, which only the size they both report gives away.
const oneDisk = async (left: string, right: string): Promise<boolean> => {
    const sizes = await Promise.all([left, right].map(async (path) => await statfs(path).then(({ blocks, bsize }) => blocks * bsize)));
    return sizes[0] === sizes[1];
};

/** What a short disk gives up of /tmp, where giving it up helps: a hosted machine's /tmp is on another disk. */
export const idleScratchRelief = (deps: IdleScratchDeps & { readonly historyRoot: string }): PressureRelief => ({
    name: "big scratch in /tmp nobody used for hours",
    free: async (enough) => ((await oneDisk(deps.root, deps.historyRoot)) ? (await sweepIdleScratch(deps, PRESSED_IDLE_MS, enough)).length : 0),
});
