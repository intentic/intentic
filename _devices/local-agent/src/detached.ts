import { spawn } from "node:child_process";
import { closeSync, openSync, type BigIntStats } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { uptime } from "node:os";
import { basename, dirname } from "node:path";
import { setTimeout } from "node:timers/promises";
import { within } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import { parseJsonOr } from "@intentic/base/json";
import { readTextIfExists } from "@intentic/base/fs";
import { isRecord } from "@intentic/base/escape";
import { writeSecretFile } from "./home.js";
import { type CliLauncher, stubCommand, windowsLaunchStub } from "./launcher.js";

// Resident background agent, one per machine, found again across processes via a pidfile. A stale pid (crash, power
// loss) must read as not-running, not a lie, so it's probed and paired with a boot token, never trusted alone.

// Signal 0 probes without touching the process: ESRCH means gone, EPERM means it exists (owned by another user), both
// alive. Exported for waits that watch one pid, where re-reading the pidfile would ask a different question.
export const isProcessAlive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
};

const BOOT_ID_PATH = "/proc/sys/kernel/random/boot_id";

// On Linux/WSL, `/proc/sys/kernel/random/boot_id` is fixed for the kernel's entire boot, so once read it never changes
// for the lifetime of this process; on other platforms it never exists.
let cachedLinuxBootToken: string | null | undefined;
let pendingLinuxBootToken: Promise<string | null> | undefined;

const readLinuxBootToken = async (): Promise<string | null> => {
    if (pendingLinuxBootToken !== undefined) {
        return await pendingLinuxBootToken;
    }
    const read = (async (): Promise<string | null> => {
        try {
            const raw = await readTextIfExists(BOOT_ID_PATH);
            const bootId = (raw ?? "").trim();
            cachedLinuxBootToken = bootId === "" ? null : `id:${bootId}`;
            return cachedLinuxBootToken;
        } finally {
            pendingLinuxBootToken = undefined;
        }
    })();
    pendingLinuxBootToken = read;
    return await read;
};

// Records which boot wrote the pidfile: probing a pid alone can't tell today's agent from an unrelated process that
// reused its number after reboot. A record from another boot is stale by construction and its pid is never probed.
const bootToken = async (): Promise<string> => {
    if (process.platform === "linux") {
        // Linux/WSL: a fresh UUID per boot, exact and immune to clock changes (e.g. a resynced WSL clock).
        const token = cachedLinuxBootToken !== undefined ? cachedLinuxBootToken : await readLinuxBootToken();
        if (token !== null) {
            return token;
        }
    }
    // Elsewhere: boot start time via uptime(), which counts through sleep so a resumed laptop is the same boot.
    return `at:${Math.round(Date.now() - uptime() * 1000)}`;
};

// Tolerance for `at:` stamps only (anchored to Date.now, which can step); a false mismatch risks a duplicate agent.
// `id:` stamps compare exactly.
const SAME_BOOT_MS = 120_000;

const sameBoot = (written: string, current: string): boolean => {
    if (!written.startsWith("at:") || !current.startsWith("at:")) {
        return written === current;
    }
    return Math.abs(Number(written.slice(3)) - Number(current.slice(3))) <= SAME_BOOT_MS;
};

// The agent behind a pidfile, as it stamped itself: the build it runs and who restarts it are known only to it.
export interface PidRecord {
    readonly pid: number;
    readonly build?: string;
    readonly supervisor?: string;
}

interface PidFile extends PidRecord {
    readonly boot: string;
}

// One producer, so `livePidRecord` reads exactly one shape.
export const pidFileBody = async (record: PidRecord): Promise<string> => JSON.stringify({ ...record, boot: await bootToken() });

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

const parsePidFile = (raw: string): PidFile | undefined => {
    const parsed = parseJsonOr(raw, undefined);
    if (!isRecord(parsed)) {
        return undefined;
    }
    const { pid, boot } = parsed;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || typeof boot !== "string") {
        return undefined;
    }
    const build = text(parsed["build"]);
    const supervisor = text(parsed["supervisor"]);
    return { pid, boot, ...(build === undefined ? {} : { build }), ...(supervisor === undefined ? {} : { supervisor }) };
};

interface CachedPidFile {
    readonly dev: bigint;
    readonly ino: bigint;
    readonly size: bigint;
    readonly mtimeNs: bigint;
    readonly ctimeNs: bigint;
    readonly file: PidFile | undefined;
}

const MAX_PID_CACHE = 64;
const pidFileCache = new Map<string, CachedPidFile>();

// A replacement can keep the old size and modification time. Check file identity and change time too, and evict on any
// failure so a transient read error is retried on the next poll.
const readCachedPidFile = async (pidPath: string): Promise<PidFile | undefined> => {
    let info: BigIntStats | undefined;
    try {
        info = await stat(pidPath, { bigint: true });
    } catch (error) {
        pidFileCache.delete(pidPath);
        info = undefinedIfMissing(error);
    }
    if (info === undefined) {
        return undefined;
    }
    const cached = pidFileCache.get(pidPath);
    if (
        cached !== undefined &&
        cached.dev === info.dev &&
        cached.ino === info.ino &&
        cached.size === info.size &&
        cached.mtimeNs === info.mtimeNs &&
        cached.ctimeNs === info.ctimeNs
    ) {
        return cached.file;
    }
    let raw: string | undefined;
    try {
        raw = await readTextIfExists(pidPath);
    } catch (error) {
        pidFileCache.delete(pidPath);
        throw error;
    }
    if (raw === undefined) {
        pidFileCache.delete(pidPath);
        return undefined;
    }
    const file = parsePidFile(raw);
    if (pidFileCache.size >= MAX_PID_CACHE && !pidFileCache.has(pidPath)) {
        pidFileCache.clear();
    }
    pidFileCache.set(pidPath, {
        dev: info.dev,
        ino: info.ino,
        size: info.size,
        mtimeNs: info.mtimeNs,
        ctimeNs: info.ctimeNs,
        file,
    });
    return file;
};

// Undefined covers every record with nothing to reach (no file, torn, another boot, an exited pid): callers treat them alike.
export const livePidRecord = async (pidPath: string): Promise<PidRecord | undefined> => {
    const file = await readCachedPidFile(pidPath);
    if (file === undefined || !sameBoot(file.boot, await bootToken()) || !isProcessAlive(file.pid)) {
        return undefined;
    }
    const { boot: _boot, ...record } = file;
    return record;
};

export const livePid = async (pidPath: string): Promise<number | undefined> => (await livePidRecord(pidPath))?.pid;

// Long enough for a concurrent claimer's write to land, so the re-read after it names the last writer.
const CLAIM_SETTLE_MS = 150;

export type PidClaim = { readonly claimed: true } | { readonly claimed: false; readonly holder: PidRecord };

// Last writer wins and every claimer re-reads after the settle, so two starters racing for one file never both keep it.
export const claimPidFile = async (pidPath: string, dir: string, record: PidRecord): Promise<PidClaim> => {
    const holder = await livePidRecord(pidPath);
    if (holder !== undefined && holder.pid !== record.pid) {
        return { claimed: false, holder };
    }
    await writeSecretFile(pidPath, dir, await pidFileBody(record));
    await setTimeout(CLAIM_SETTLE_MS);
    const settled = await livePidRecord(pidPath);
    return settled === undefined || settled.pid === record.pid ? { claimed: true } : { claimed: false, holder: settled };
};

// The holder's lease check: a missing or dead record is written back, and another live pid means this process lost it.
export const holdPidFile = async (pidPath: string, dir: string, record: PidRecord): Promise<boolean> => {
    const now = await livePidRecord(pidPath);
    if (now === undefined) {
        await writeSecretFile(pidPath, dir, await pidFileBody(record));
        return true;
    }
    return now.pid === record.pid;
};

// Removes the pidfile only while it still names `pid`, so a stopper never deletes the claim of whoever replaced it.
export const releasePidFile = async (pidPath: string, pid: number): Promise<boolean> => {
    const file = parsePidFile((await readTextIfExists(pidPath)) ?? "");
    if (file !== undefined && file.pid !== pid) {
        return false;
    }
    await rm(pidPath, { force: true });
    pidFileCache.delete(pidPath);
    return true;
};

const STOP_POLL_MS = 50;

// Signalled AND gone, not merely signalled: a caller about to replace what the process holds must wait it out.
export const stopProcess = async (pid: number, timeoutMs: number): Promise<void> => {
    try {
        process.kill(pid, "SIGTERM");
    } catch {
        return;
    }
    // allow(product-polling): the pid is not this process's child (an agent an earlier command started), so its exit raises no
    // event here; bounded at `timeoutMs`, once per stop
    for (let waited = 0; waited < timeoutMs && isProcessAlive(pid); waited += STOP_POLL_MS) {
        // a bounded wait for one pid, by definition serial
        await setTimeout(STOP_POLL_MS);
    }
};

// `detached` on every platform: POSIX gives the agent its own session; on Windows, without it the agent dies with its
// parent. DETACHED_PROCESS and CREATE_NO_WINDOW cannot be combined, so every child spawned from inside the agent passes
// windowsHide itself; the launcher stub uses CREATE_NO_WINDOW instead, which its own children inherit.

// How long to wait to confirm the agent is really up: short enough for a setup command, long enough that slow process
// creation isn't mistaken for a crash.
const SETTLE_MS = 2_000;
const SETTLE_POLL_MS = 100;

// How long the stub (which just starts one process and exits) is given to answer with a pid before it's treated as
// wedged.
const STUB_REPLY_MS = 10_000;

// How long a stub that has already exited in failure is given to finish saying why: `exit` can beat the last of its
// stderr, and that text is the whole of the error message.
const STUB_DRAIN_MS = 250;

/* HOW BIG THIS AGENT'S LOG MAY GET before the previous one is set aside: one rollover kept, so the file is bounded at
   twice this and the run before the current one is still readable. */
export const LOG_ROTATE_BYTES = 8 * 1024 * 1024;

// Rolled here, where the file is OPENED, and nowhere else: a running agent inherits the handle its parent opened, so
// renaming the path from inside it just moves a name the agent is no longer writing to. Best-effort by construction —
// a log that could not be rolled is not a reason to refuse to start the thing that writes it.
export const rotateIfLarge = async (logPath: string, limit = LOG_ROTATE_BYTES): Promise<void> => {
    const size = await stat(logPath)
        .then((file) => file.size)
        .catch(() => 0);
    if (size >= limit) {
        await rename(logPath, `${logPath}.1`).catch(() => undefined);
    }
};

/* THE LOG'S FOLDER, MADE BEFORE ANYTHING OPENS THE LOG (2026-12-04). Neither this spawn nor a supervisor (systemd's
   `StandardOutput=append:`, launchd's StandardOutPath) creates it, and an agent whose folder nothing had made yet never
   started: Passwords' first setup on Ubuntu 24.04 failed with ENOENT on ~/.intentic/keyring/keyring.log while its user
   unit restarted on exit 209/STDOUT every 5 s. 0700, the mode every agent home keeps (home.ts). */
export const ensureLogFolder = async (logPath: string): Promise<void> => {
    await mkdir(dirname(logPath), { recursive: true, mode: 0o700 });
};

// What a start answers: the agent's pid and, when this process is its parent, its exit to hear.
interface Started {
    readonly pid: number;
    readonly exited?: Promise<void>;
}

// Starts the agent directly, the way every platform without a stub does.
const spawnHere = (logPath: string, launcher: CliLauncher, args: readonly string[]): Started => {
    const logFd = openSync(logPath, "a");
    const [command, ...leading] = launcher;
    const child = spawn(command, [...leading, ...args], { detached: true, stdio: ["ignore", logFd, logFd] });
    // The child has its own copies.
    closeSync(logFd);
    // Heard before the unref, which a listener does not undo: the child still keeps nothing alive.
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    child.unref();
    if (child.pid === undefined) {
        throw new Error(`could not start ${command} in the background. Details: ${logPath}`);
    }
    return { pid: child.pid, exited };
};

/* Read the first complete pid line because the stub exits before its child closes the inherited pipes. */
export const spawnThroughStub = async (stub: string, logPath: string, launcher: CliLauncher, args: readonly string[]): Promise<number> => {
    const [command, ...rest] = stubCommand(stub, logPath, [...launcher, ...args]);
    const child = spawn(command, rest, { detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let answered = "";
    let complained = "";
    let stderrEnded = child.stderr === null;
    try {
        return await new Promise<number>((resolve, reject) => {
            let done = false;
            let drainTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
            const timer = globalThis.setTimeout(() => {
                child.kill();
                settle(() => reject(new Error(`${basename(stub)} did not answer within ${STUB_REPLY_MS}ms. Details: ${logPath}`)));
            }, STUB_REPLY_MS);
            timer.unref();
            const settle = (outcome: () => void): void => {
                if (done) {
                    return;
                }
                done = true;
                clearTimeout(timer);
                if (drainTimer !== undefined) {
                    clearTimeout(drainTimer);
                    drainTimer = undefined;
                }
                outcome();
            };
            const refused = (): Error => {
                const said = complained.trim();
                return new Error(`${basename(stub)} could not start the background agent${said === "" ? "" : `: ${said}`}. Details: ${logPath}`);
            };
            child.stdout?.on("data", (chunk: Buffer) => {
                answered += chunk.toString();
                const end = answered.indexOf("\n");
                if (end < 0) {
                    return;
                }
                const pid = Number(answered.slice(0, end).trim());
                settle(() => (Number.isInteger(pid) && pid > 0 ? resolve(pid) : reject(refused())));
            });
            child.stderr?.on("data", (chunk: Buffer) => (complained += chunk.toString()));
            child.stderr?.once("end", () => {
                stderrEnded = true;
                if (drainTimer !== undefined) {
                    settle(() => reject(refused()));
                }
            });
            child.once("error", (error) => settle(() => reject(error)));
            // A stub that exits 0 has started something and printed its pid; the line is already in flight and the
            // timeout above covers one that never arrives. Only a non-zero exit is news, and it comes with no agent
            // holding the pipes open, so reject as soon as stderr ends (bounded by STUB_DRAIN_MS).
            child.once("exit", (code) => {
                if (code === 0) {
                    return;
                }
                if (stderrEnded) {
                    settle(() => reject(refused()));
                    return;
                }
                drainTimer = globalThis.setTimeout(() => settle(() => reject(refused())), STUB_DRAIN_MS);
                drainTimer.unref();
            });
        });
    } finally {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
    }
};

// Answers the pid only once the agent survives the settle window: a pid alone proves only that a process was created,
// not that it kept running. `finishes` is for the children that are a TASK rather than a agent — they do their work and
// exit, often inside the window, and reading that as a crash would report every fast success as a failure.
export const spawnDetached = async (
    logPath: string,
    launcher: CliLauncher,
    args: readonly string[],
    { finishes = false }: { readonly finishes?: boolean } = {},
): Promise<number> => {
    await ensureLogFolder(logPath);
    await rotateIfLarge(logPath);
    const stub = windowsLaunchStub(launcher);
    const { pid, exited }: Started = stub === undefined ? spawnHere(logPath, launcher, args) : { pid: await spawnThroughStub(stub, logPath, launcher, args) };
    if (finishes) {
        return pid;
    }
    const stopped = (): Error => new Error(`the background agent started and stopped immediately (pid ${pid}). Details: ${logPath}`);
    if (exited !== undefined) {
        // This process is its parent: its exit is heard, and the window is one timer.
        if (await within(exited.then(() => true), SETTLE_MS, false, { unref: true })) {
            throw stopped();
        }
        return pid;
    }
    // allow(product-polling): through the Windows stub the agent is a grandchild this process holds no handle on, so its exit
    // raises no event here; looked at for the two seconds of the window, once per start
    for (let waited = 0; waited < SETTLE_MS; waited += SETTLE_POLL_MS) {
        await setTimeout(SETTLE_POLL_MS);
        if (!isProcessAlive(pid)) {
            throw stopped();
        }
    }
    return pid;
};
