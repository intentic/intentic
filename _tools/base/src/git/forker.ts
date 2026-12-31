import { type ChildRun, type ChildRunEnd, runChild } from "./child-run.js";

// Child half of the resident forker (runner.ts has the rationale): execs what the parent asks and sends back the result.
// Nothing else may be added; every git and tmux the daemon runs forks from this address space, so it must stay minimal.

export interface ForkRequest {
    readonly id: number;
    readonly command: string;
    readonly args: readonly string[];
    readonly maxBuffer: number;
    // Milliseconds before the command is ended; absent is no limit.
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
// them. `execMs` is timed here, not by the parent; the gap to the parent's clock is its own event-loop stall, not git's
// time. `ended` is set when a ForkKill or the request's timeout ended the command, which the parent reads as that rather
// than as git's failure.
export interface ForkResponse extends ChildRunEnd {
    readonly id: number;
}

const send = process.send?.bind(process);
if (send === undefined) {
    throw new Error("the forker started without an IPC channel");
}

// The commands still running, by request id, for a ForkKill to reach.
const running = new Map<number, ChildRun>();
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
        running.get(message.kill)?.stop();
        return;
    }
    const { id, command, args, maxBuffer, timeout, cwd } = message;
    let answered = false;
    const run = runChild(command, args, { maxBuffer, timeout, cwd, env: resolveEnv(message) }, (end) => {
        answered = true;
        running.delete(id);
        send({ id, ...end } satisfies ForkResponse);
    });
    // A command that could not start has answered already.
    if (!answered) {
        running.set(id, run);
    }
});

// Exit rather than linger as an orphan holding a dead pipe once the parent is gone.
process.on("disconnect", () => process.exit(0));
