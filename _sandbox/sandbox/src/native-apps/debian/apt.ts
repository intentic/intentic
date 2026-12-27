import type { ChildProcess } from "node:child_process";
import { spawnAs } from "../../workload/workload-class.js";
import { type AptStatus, parseAptStatus } from "./apt-status.js";

/* ONE apt-get CALL, WATCHED (2026-12-21): its status lines (apt-status.ts) handed over as they come, its output kept
   for the job's log, and a stop that ends it. Run as an install workload (workload-class.ts), noninteractive, waiting
   for dpkg's lock rather than failing on it while an agent's own apt runs. A conffile question keeps the file a
   package already has, since nobody is there to answer it. */

// How much of apt's output a job keeps: the tail a failure is read from and an agent is handed.
const KEPT_OUTPUT = 64 * 1024;
// How long apt waits for another apt or dpkg to finish before giving up on the lock.
const LOCK_WAIT_S = 600;
// The descriptor the status lines come on.
const STATUS_FD = 3;

export interface AptRun {
    readonly done: Promise<{ readonly code: number; readonly output: string }>;
    // Ends it (TERM, then KILL a few seconds later); `done` still settles.
    readonly stop: () => void;
}

export type AptRunner = (args: readonly string[], onStatus: (status: AptStatus) => void) => AptRun;

// Any other program a job runs (an AppImage unpacking itself), watched the same way.
export type CommandRunner = (command: string, args: readonly string[], cwd: string) => AptRun;

// One file fetched whole, its bytes counted as they come (`total` 0 where the server does not say), stopped by the signal.
export type Downloader = (url: string, dest: string, options: { readonly signal: AbortSignal; readonly onProgress: (done: number, total: number) => void }) => Promise<void>;

const STOP_GRACE_MS = 5_000;

const watched = (child: ChildProcess, onLine?: (line: string) => void): AptRun => {
    let output = "";
    const keep = (chunk: Buffer | string): void => {
        output = `${output}${chunk.toString()}`.slice(-KEPT_OUTPUT);
    };
    let pending = "";
    child.stdio[STATUS_FD]?.on("data", (chunk: Buffer) => {
        pending += chunk.toString();
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
            onLine?.(line);
        }
    });
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const done = new Promise<{ code: number; output: string }>((resolve) => {
        child.once("error", (error) => resolve({ code: 127, output: `${output}\n${error.message}` }));
        child.once("close", (code, signal) => resolve({ code: code ?? (signal === null ? 1 : 130), output }));
    });
    return {
        done,
        stop: () => {
            if (child.exitCode !== null || child.signalCode !== null) {
                return;
            }
            child.kill("SIGTERM");
            setTimeout(() => {
                if (child.exitCode === null && child.signalCode === null) {
                    child.kill("SIGKILL");
                }
            }, STOP_GRACE_MS).unref();
        },
    };
};

export const runApt: AptRunner = (args, onStatus) => {
    const child: ChildProcess = spawnAs(
        { class: "install" },
        process.env["INTENTIC_APT_GET"] ?? "apt-get",
        [
            "-q",
            "-o",
            `APT::Status-Fd=${STATUS_FD}`,
            "-o",
            `DPkg::Lock::Timeout=${LOCK_WAIT_S}`,
            "-o",
            "Dpkg::Options::=--force-confdef",
            "-o",
            "Dpkg::Options::=--force-confold",
            ...args,
        ],
        { env: { ...process.env, DEBIAN_FRONTEND: "noninteractive" }, stdio: ["ignore", "pipe", "pipe", "pipe"] },
    );
    return watched(child, (line) => {
        const status = parseAptStatus(line);
        if (status !== undefined) {
            onStatus(status);
        }
    });
};

export const runCommand: CommandRunner = (command, args, cwd) =>
    watched(spawnAs({ class: "install" }, command, [...args], { cwd, stdio: ["ignore", "pipe", "pipe"] }));
