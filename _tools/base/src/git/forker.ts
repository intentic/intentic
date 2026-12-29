import { type ChildProcess, execFile } from "node:child_process";

// Child half of the resident forker (runner.ts has the rationale): execs what the parent asks and sends back the result.
// Nothing else may be added; every git and tmux the daemon runs forks from this address space, so it must stay minimal.

export interface ForkRequest {
    readonly id: number;
    readonly command: string;
    readonly args: readonly string[];
    readonly maxBuffer: number;
    // Milliseconds before the command is killed; absent is no limit.
    readonly timeout?: number;
    // Absent runs it in this process's own working directory.
    readonly cwd?: string;
    // Whole child environment when set (legacy / direct callers); absent uses the synced baseEnv (+ optional overrides).
    readonly env?: Readonly<Record<string, string | undefined>>;
    // Small delta overlaid onto the synced baseEnv, avoiding JSON-serializing ~80 process.env keys on every git call.
    readonly envOverrides?: Readonly<Record<string, string>>;
    // When true, starts from the C-locale untranslated variant of baseEnv.
    readonly untranslated?: boolean;
}

// Updates the cached base environments held inside the forker so per-call requests carry only overrides.
export interface ForkBaseEnv {
    readonly baseEnv: Readonly<Record<string, string | undefined>>;
    readonly untranslatedBaseEnv: Readonly<Record<string, string | undefined>>;
}

// Ends the command a request started (SIGTERM, which git answers by removing its own index.lock), for a run a person
// can stop; a request that already finished is past stopping and answers as it would have.
export interface ForkKill {
    readonly kill: number;
}

// `failure` reduces execFile's error to `message` and `code`; stdout/stderr ride outside since execFile always reports
// them.
export interface ForkResponse {
    readonly id: number;
    readonly stdout: string;
    readonly stderr: string;
    // Timed here, not by the parent; the gap to the parent's clock is its own event-loop stall, not git's time.
    readonly execMs: number;
    readonly failure?: { readonly message: string; readonly code?: number | string };
    // Set when a ForkKill ended the command, the one ending the parent reads as an abort rather than as git's failure.
    readonly aborted?: true;
}

const send = process.send?.bind(process);
if (send === undefined) {
    throw new Error("the forker started without an IPC channel");
}

// The commands still running, by request id, for a ForkKill to reach; `stopped` holds the ones it reached.
const running = new Map<number, ChildProcess>();
const stopped = new Set<number>();
// Synced base environments pushed by the parent whenever process.env or ownEnv changes.
let baseEnv: Readonly<Record<string, string | undefined>> | undefined;
let untranslatedBaseEnv: Readonly<Record<string, string | undefined>> | undefined;

const resolveEnv = (request: ForkRequest): Readonly<Record<string, string | undefined>> | undefined => {
    if (request.env !== undefined) {
        return request.env;
    }
    const base = request.untranslated === true ? untranslatedBaseEnv : baseEnv;
    if (base === undefined) {
        return request.envOverrides === undefined ? undefined : { ...process.env, ...request.envOverrides };
    }
    return request.envOverrides === undefined ? base : { ...base, ...request.envOverrides };
};

process.on("message", (message: ForkRequest | ForkKill | ForkBaseEnv) => {
    if ("baseEnv" in message) {
        baseEnv = message.baseEnv;
        untranslatedBaseEnv = message.untranslatedBaseEnv;
        return;
    }
    if ("kill" in message) {
        // kill() is false for a command that already exited, whose own answer then stands.
        if (running.get(message.kill)?.kill("SIGTERM") === true) {
            stopped.add(message.kill);
        }
        return;
    }
    const request = message;
    const resolvedEnv = resolveEnv(request);
    const from = process.hrtime.bigint();
    try {
        const child = execFile(
            request.command,
            [...request.args],
            {
                maxBuffer: request.maxBuffer,
                ...(request.timeout !== undefined ? { timeout: request.timeout } : {}),
                ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
                ...(resolvedEnv !== undefined ? { env: resolvedEnv } : {}),
            },
            (error, stdout, stderr) => {
                running.delete(request.id);
                const answer: ForkResponse = {
                    id: request.id,
                    stdout,
                    stderr,
                    execMs: Number(process.hrtime.bigint() - from) / 1e6,
                    // A null code (signal-killed) carries nothing to branch on; omitted rather than passed through.
                    ...(error === null
                        ? {}
                        : {
                              failure: {
                                  message: error.message,
                                  ...(error.code !== undefined && error.code !== null ? { code: error.code } : {}),
                              },
                          }),
                };
                send(stopped.delete(request.id) ? { ...answer, aborted: true } : answer);
            },
        );
        running.set(request.id, child);
    } catch (error) {
        // posix_spawn reports an argv past the OS's ARG_MAX by throwing synchronously (spawn E2BIG), ahead of the
        // callback; uncaught here it would kill the forker and reject every git in flight with it. The call itself
        // failed, so answer as that one call's failure and stay alive for the next request.
        // SAFETY: execFile's synchronous throw is its own ErrnoException (spawn errors); a non-object throw degrades
        // to `code` undefined and `message` undefined-stringified, which the parent reports as-is.
        const spawnError = error as NodeJS.ErrnoException;
        const said = { message: String(spawnError.message) };
        const response: ForkResponse = {
            id: request.id,
            stdout: "",
            stderr: "",
            execMs: Number(process.hrtime.bigint() - from) / 1e6,
            failure: spawnError.code === undefined ? said : { ...said, code: spawnError.code },
        };
        send(response);
    }
});

// Exit rather than linger as an orphan holding a dead pipe once the parent is gone.
process.on("disconnect", () => process.exit(0));
