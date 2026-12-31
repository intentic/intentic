import { type ChildProcess, execFile } from "node:child_process";
import { readFileSync } from "node:fs";

// One command run to its end, and ended when told to. The forker runs every command through this, and so does the
// runner where there is no forker, so a limit and a stop mean the same in both.

export interface ChildRunOptions {
    readonly maxBuffer: number;
    // Milliseconds before the command is ended; absent is no limit.
    readonly timeout?: number | undefined;
    readonly cwd?: string | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    // Hears stderr as the command writes it.
    readonly onStderr?: ((chunk: string) => void) | undefined;
}

export interface ChildRunEnd {
    readonly stdout: string;
    readonly stderr: string;
    readonly execMs: number;
    readonly failure?: { readonly message: string; readonly code?: number | string };
    // Why it was ended rather than ending by itself; absent when its own exit stands.
    readonly ended?: "stopped" | "timeout";
}

export interface ChildRun {
    readonly pid: number | undefined;
    // Ends the command (SIGTERM, which git answers by removing its own locks). One that already exited keeps its answer.
    readonly stop: () => void;
}

// From SIGTERM to SIGKILL. Git leaves within milliseconds of SIGTERM; a slow disk may keep it in a write for longer.
const KILL_GRACE_MS = 10_000;
// From SIGKILL to answering without the exit: a process the kernel holds (a disk or a mount that does not answer) runs
// no more of its own code, so whoever waits for it need not wait for the disk too.
const KILLED_WAIT_MS = 1_000;

interface Descendant {
    readonly pid: number;
    // The kernel's start time, which tells this process from a later one given the same id.
    readonly since: string | undefined;
}

// Absent where there is no /proc (a Mac), where only the command itself is ended.
const startOf = (pid: number): string | undefined => {
    try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        // The command's name is in parentheses and may hold spaces; the start time is the 20th field after it.
        return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    } catch {
        return undefined;
    }
};

const childrenOf = (pid: number): readonly number[] => {
    try {
        return readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").split(" ").filter(Boolean).map(Number);
    } catch {
        return [];
    }
};

const descendantsOf = (pid: number): readonly Descendant[] =>
    childrenOf(pid).flatMap((child) => [{ pid: child, since: startOf(child) }, ...descendantsOf(child)]);

const signalIfSame = ({ pid, since }: Descendant, signal: NodeJS.Signals): void => {
    if (since === undefined || startOf(pid) !== since) {
        return;
    }
    try {
        process.kill(pid, signal);
    } catch {
        // It ended between the two reads.
    }
};

/**
 * Runs a command and answers `done` once. A command that is ended takes what it started along: a wrapper script's git, or
 * a hook's test run, would otherwise go on holding the output open, and the answer with it.
 */
export const runChild = (command: string, args: readonly string[], options: ChildRunOptions, done: (end: ChildRunEnd) => void): ChildRun => {
    const from = process.hrtime.bigint();
    let ended: ChildRunEnd["ended"];
    let ending = false;
    let answered = false;
    let limit: NodeJS.Timeout | undefined;
    let next: NodeJS.Timeout | undefined;
    const answer = (stdout: string, stderr: string, failure: ChildRunEnd["failure"]): void => {
        if (answered) {
            return;
        }
        answered = true;
        clearTimeout(limit);
        // A pending SIGKILL still reaches what the command left behind, without holding this process open for it.
        next?.unref();
        done({
            stdout,
            stderr,
            execMs: Number(process.hrtime.bigint() - from) / 1e6,
            ...(failure === undefined ? {} : { failure }),
            ...(ended === undefined ? {} : { ended }),
        });
    };
    let child: ChildProcess;
    try {
        child = execFile(
            command,
            [...args],
            {
                maxBuffer: options.maxBuffer,
                ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
                ...(options.env !== undefined ? { env: { ...options.env } } : {}),
            },
            (error, stdout, stderr) =>
                // A null code (signal-killed) carries nothing to branch on; omitted rather than passed through.
                answer(
                    stdout,
                    stderr,
                    error === null ? undefined : { message: error.message, ...(error.code !== undefined && error.code !== null ? { code: error.code } : {}) },
                ),
        );
    } catch (error) {
        // posix_spawn reports an argv past the OS's ARG_MAX by throwing synchronously (spawn E2BIG), ahead of the
        // callback; uncaught in the forker it would reject every git in flight with this one.
        // SAFETY: execFile's synchronous throw is its own ErrnoException (spawn errors); a non-object throw degrades to
        // `code` undefined and `message` undefined-stringified, which the caller reports as-is.
        const { message, code } = error as NodeJS.ErrnoException;
        answer("", "", code === undefined ? { message: String(message) } : { message: String(message), code });
        return { pid: undefined, stop: () => undefined };
    }
    const { onStderr } = options;
    if (onStderr !== undefined) {
        child.stderr?.on("data", (chunk: Buffer | string) => onStderr(String(chunk)));
    }
    const end = (reason: NonNullable<ChildRunEnd["ended"]>): void => {
        if (answered || ending) {
            return;
        }
        ending = true;
        const below = child.pid === undefined ? [] : descendantsOf(child.pid);
        // False for a command that already exited while something it started holds its output: its own exit then stands.
        if (child.kill("SIGTERM")) {
            ended = reason;
        }
        for (const descendant of below) {
            signalIfSame(descendant, "SIGTERM");
        }
        next = setTimeout(() => {
            child.kill("SIGKILL");
            for (const descendant of below) {
                signalIfSame(descendant, "SIGKILL");
            }
            child.stdout?.destroy();
            child.stderr?.destroy();
            if (!answered) {
                next = setTimeout(() => answer("", "", { message: `${command} was killed and has not exited` }), KILLED_WAIT_MS);
            }
        }, KILL_GRACE_MS);
    };
    if (options.timeout !== undefined && options.timeout > 0) {
        limit = setTimeout(() => end("timeout"), options.timeout);
    }
    return { pid: child.pid, stop: () => end("stopped") };
};
