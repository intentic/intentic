import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, execFile, fork } from "node:child_process";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { promisify } from "node:util";
import { sleep } from "../async.js";
import { settleOnCopy } from "./index-settle.js";
import { stderrOf } from "../errors.js";
import { untranslatedEnv } from "../node/untranslated-env.js";
import { type ChildRunEnd, runChild } from "./child-run.js";
import { GIT_DURABILITY_ARGS, reportGitFailure } from "./durability.js";
import type { ForkBaseEnv, ForkKill, ForkRequest, ForkResponse } from "./forker.js";
import { commandBounds, gitLimitMs } from "./limits.js";
import { clearStaleLock } from "./locks.js";
import { pathspecArgs, subcommandOf } from "./pathspecs.js";

// Import this rather than re-wrapping execFile elsewhere.
// allow(primitive-tiers): this is the git door itself, the one promisified execFile every short git call goes through.
export const exec = promisify(execFile);

/* WHAT A REPOSITORY MAY NOT RUN IN THIS PROCESS'S GIT (2026-12-20). Git runs what a repository's own files name: its
   hooks (or those core.hooksPath points at, often a folder of the checkout itself) and its fsmonitor. Every git this
   runner starts runs as whoever runs the daemon, over checkouts an agent writes, and a jailed turn's agent writes them
   too (sandbox conversations/worktrees/git-guard.ts): a hook it edited ran as root on the next checkpoint, version
   commit or ref update (reference-transaction runs on every one). So no hook runs and no fsmonitor starts, on the
   command line, which outranks every config file. The one exception is a commit a person presses, which asks for the
   repository's hooks (RUN_REPO_HOOKS) where nothing jailed could have written them. A git run in a terminal does not pass
   through here: a push and an extension's checkout say GIT_HOOKS_OFF themselves by the same rule. */
export const GIT_HOOKS_OFF = ["-c", "core.hooksPath=/dev/null"] as const;
export const GIT_SAFETY_ARGS = ["-c", "core.fsmonitor=false", ...GIT_HOOKS_OFF] as const;
// Merged into a call's env: that call runs the repository's own hooks. Read and dropped here, never handed to git.
const REPO_HOOKS_ENV = "INTENTIC_GIT_REPO_HOOKS";
export const RUN_REPO_HOOKS: Readonly<Record<string, string>> = { [REPO_HOOKS_ENV]: "run" };

// core.fileMode=false ignores upload-flattened permissions; the durability pairs sync every object, ref and index write
// before git reports it done (durability.ts says why).
const GIT_CONFIG_ARGS = ["-c", "core.fileMode=false", ...GIT_SAFETY_ARGS, ...GIT_DURABILITY_ARGS] as const;

// Pure read-only git verbs that never write objects, refs or the index: skipping `-c core.fsync=all -c
// core.fsyncMethod=batch` avoids parsing durability config on 80k+ read-only invocations per 12h.
const READ_ONLY_GIT_VERBS: ReadonlySet<string> = new Set([
    "status",
    "diff",
    "diff-tree",
    "diff-index",
    "diff-files",
    "ls-files",
    "ls-tree",
    "ls-remote",
    "rev-parse",
    "rev-list",
    "merge-base",
    "for-each-ref",
    "show-ref",
    "check-ignore",
    "check-attr",
    "cat-file",
    "log",
    "show",
    "count-objects",
    "symbolic-ref",
    "describe",
    "shortlog",
    "blame",
]);

const withoutDurability = (globals: readonly string[]): readonly string[] => {
    const out: string[] = [];
    for (let i = 0; i < globals.length; i += 1) {
        if (
            globals[i] === "-c" &&
            (globals[i + 1] === "core.fsync=all" || globals[i + 1] === "core.fsyncMethod=batch")
        ) {
            i += 1;
            continue;
        }
        out.push(globals[i]!);
    }
    return out;
};

// --no-optional-locks keeps status off index.lock.
export const GIT_GLOBAL_ARGS = ["--no-optional-locks", ...GIT_CONFIG_ARGS] as const;

const GIT_GLOBAL_READ_ARGS: readonly string[] = withoutDurability(GIT_GLOBAL_ARGS);

// The globals and env one call runs with: the hooks pin dropped from the globals for a call that asks for the
// repository's hooks, durability args skipped for pure read-only verbs, and the hooks flag dropped from the env.
const globalsFor = (
    globals: readonly string[],
    subcommand: string,
    env: Readonly<Record<string, string>> | undefined,
): { readonly globals: readonly string[]; readonly env: Readonly<Record<string, string>> | undefined } => {
    const wantHooks = env?.[REPO_HOOKS_ENV] === "run";
    const skipDurability = READ_ONLY_GIT_VERBS.has(subcommand);
    let nextGlobals = globals;
    if (skipDurability && !wantHooks && globals === GIT_GLOBAL_ARGS) {
        nextGlobals = GIT_GLOBAL_READ_ARGS;
    } else if (skipDurability || wantHooks) {
        let filtered = skipDurability ? withoutDurability(globals) : globals;
        if (wantHooks) {
            const at = filtered.findIndex((arg, index) => arg === GIT_HOOKS_OFF[0] && filtered[index + 1] === GIT_HOOKS_OFF[1]);
            if (at >= 0) {
                filtered = [...filtered.slice(0, at), ...filtered.slice(at + 2)];
            }
        }
        nextGlobals = filtered;
    }
    if (env?.[REPO_HOOKS_ENV] === undefined) {
        return { globals: nextGlobals, env };
    }
    const { [REPO_HOOKS_ENV]: _hooks, ...rest } = env;
    return { globals: nextGlobals, env: Object.keys(rest).length === 0 ? undefined : rest };
};

// execFile rejects stdout past 1 MiB by default; 16 MiB covers a large untracked tree without going unbounded.
const MAX_GIT_OUTPUT = 16 * 1024 * 1024;

// Retries only on index.lock contention (two writers); any other git failure surfaces on the first attempt.
const LOCK_CONTENTION = /index\.lock.*File exists|Unable to create.*\.lock/i;
const RETRY_ATTEMPTS = 6;

// Read in English whatever the caller's locale, since every git this runner starts runs untranslated (runForked).
const isLockContention = (error: unknown): boolean => LOCK_CONTENTION.test(stderrOf(error) ?? "");

// Whether the lock git refused on was stale and is gone now.
const clearedStaleLock = async (dir: string, error: unknown): Promise<boolean> => {
    // a lock that cannot be read or removed stays, and git's own error surfaces as it always did.
    return (await clearStaleLock(dir, stderrOf(error) ?? "").catch(() => undefined)) !== undefined;
};

// Runs a git subcommand in `dir`; injectable so callers are testable without a real repo, shared with the CLI's adopt.
// `env` merges over the process env, for flags with no CLI spelling (GIT_INDEX_FILE), and is optional.
export type GitRunner = (
    dir: string,
    args: readonly string[],
    env?: Readonly<Record<string, string>>,
) => Promise<{ readonly stdout: string; readonly stderr: string }>;

// git stdout as raw bytes, for `cat-file -p` on a non-text blob (an image diff); GitRunner's utf8 decode would corrupt
// it. No lock retry (a read takes no lock) and no forker (one-off interactive read, not the per-poll case it
// optimizes).
export const gitBytes = async (dir: string, args: readonly string[], maxBytes: number): Promise<Buffer> => {
    const { stdout } = await exec("git", [...GIT_GLOBAL_ARGS, "-C", dir, ...pathspecArgs(args)], {
        maxBuffer: maxBytes,
        encoding: "buffer",
        env: untranslatedEnv(process.env),
        timeout: gitLimitMs(subcommandOf(args) ?? "", true),
    });
    return stdout;
};

// A resident child is forked once at startup; every later git and tmux forks from it instead of this process, whose
// fork cost scales with its own resident size. Falls back to exec'ing directly if the child is unavailable or dies.
type ForkedOutput = { readonly stdout: string; readonly stderr: string };
// Cost of one invocation, not what the caller waited; internal only, GitRunner exposes just stdout/stderr.
type GitRun = ForkedOutput & { readonly execMs: number };
interface WaitingRun {
    readonly command: string;
    readonly resolve: (value: GitRun) => void;
    readonly reject: (error: unknown) => void;
}
const inFlight = new Map<number, WaitingRun>();
let forker: ChildProcess | undefined;
let forkerUnavailable = false;
let nextRequestId = 0;

// Refs the IPC channel only while a read is in flight, so an idle daemon or finished test is never held open.
const settle = (id: number): void => {
    inFlight.delete(id);
    if (inFlight.size === 0) {
        forker?.channel?.unref?.();
    }
};

// Rebuilds execFile's rejection shape; callers read `stderr` and `code` off the returned error. `execMs` rides a failure
// too: a slow failing git and a stalled event loop are different incidents.
const failedRun = (command: string, end: ChildRunEnd, failure: NonNullable<ChildRunEnd["failure"]>): Error => {
    const { stdout, stderr, execMs } = end;
    if (end.ended === "stopped") {
        // execFile's rejection for a run its signal stopped, so a caller tells a stop from a failure.
        return Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR", stdout, stderr, execMs });
    }
    if (end.ended === "timeout") {
        const said = `${command} was still running after ${formatLimit(execMs)} and was stopped`;
        return Object.assign(new Error(said), { code: "ETIMEDOUT", stdout, stderr, execMs });
    }
    return Object.assign(new Error(failure.message), { ...(failure.code !== undefined ? { code: failure.code } : {}), stdout, stderr, execMs });
};

const formatLimit = (ms: number): string => (ms < 120_000 ? `${String(Math.round(ms / 1000))} s` : `${String(Math.round(ms / 60_000))} min`);

const settleRun = (command: string, end: ChildRunEnd, resolve: (value: GitRun) => void, reject: (error: unknown) => void): void => {
    if (end.failure !== undefined || end.ended !== undefined) {
        reject(failedRun(command, end, end.failure ?? { message: `${command} was stopped` }));
        return;
    }
    resolve({ stdout: end.stdout, stderr: end.stderr, execMs: end.execMs });
};

// Zero when the failure happened before any child ran: a dead channel, or a fork that never started.
const failedExecMs = (error: unknown): number => {
    const reported = (error as { execMs?: unknown }).execMs;
    return typeof reported === "number" ? reported : 0;
};

// May not exist under the `src` export condition; checked once so a dead child isn't forked on every call.
const forkerModule = new URL("./forker.js", import.meta.url);

const residentForker = (): ChildProcess | undefined => {
    if (forker !== undefined || forkerUnavailable) {
        return forker;
    }
    if (!existsSync(forkerModule)) {
        forkerUnavailable = true;
        return undefined;
    }
    // execArgv: [] keeps the child a bare forking stub; stderr is inherited so a dying child says why.
    const started = fork(forkerModule, { execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"] });
    started.on("message", (message) => {
        const response = message as ForkResponse;
        const waiting = inFlight.get(response.id);
        if (waiting === undefined) {
            return;
        }
        settle(response.id);
        settleRun(waiting.command, response, waiting.resolve, waiting.reject);
    });
    // A dead forker's in-flight reads are rejected rather than left hanging; the next call starts a fresh child.
    // The code and signal are the only account of why it died (its stderr is inherited, but a crash may outrun the
    // flush); they ride the rejection's `cause` so a log or card can say more than "the forker exited".
    started.on("exit", (code, signal) => {
        forker = undefined;
        const orphaned = [...inFlight.values()];
        inFlight.clear();
        if (orphaned.length > 0) {
            console.error(`git: the forker exited (code ${String(code)}, signal ${String(signal)}) with ${String(orphaned.length)} call(s) in flight`);
        }
        for (const waiting of orphaned) {
            waiting.reject(new Error("the forker exited", { cause: { code, signal } }));
        }
    });
    // A fork that cannot start is not the command's failure; every call falls back to exec'ing directly.
    started.on("error", () => {
        forkerUnavailable = true;
    });
    started.unref();
    started.channel?.unref?.();
    forker = started;
    return forker;
};

// Any other command run on a timer (tmux, a status probe), forked from the same child as git and for the same reason;
// resolves and rejects in execFile's shapes.
export const forkedExec = async (command: string, args: readonly string[], options: Partial<ForkedOptions> = {}): Promise<ForkedOutput> => {
    const { stdout, stderr } = await runForked(command, args, { ...options, maxBuffer: options.maxBuffer ?? MAX_GIT_OUTPUT });
    return { stdout, stderr };
};

// Bulk-only memory cap, not a scheduling one; interactive git is never queued, so agents can't slow the panel.
const BULK_SLOTS = Math.max(2, Math.floor(availableParallelism() / 4));

// Network verbs skip the bulk slot (latency, not memory); `remote`/`remote -v` read local config, so excluded.
const UNBOUNDED = new Set(["push", "fetch", "pull", "clone", "ls-remote", "submodule"]);

let activeBulk = 0;
// Resolvers woken in arrival order; a plain array, since this queue is empty or a few deep, never large.
const waitingBulk: (() => void)[] = [];

// Undefined means start now, keeping the uncontended case off the microtask queue; otherwise a promise for a slot.
const acquireBulk = (): Promise<void> | undefined => {
    if (activeBulk < BULK_SLOTS) {
        activeBulk += 1;
        return undefined;
    }
    return new Promise<void>((resolve) => waitingBulk.push(resolve));
};

const releaseBulk = (): void => {
    activeBulk -= 1;
    const next = waitingBulk.shift();
    if (next === undefined) {
        return;
    }
    activeBulk += 1;
    next();
};

/**
 * Agent-side git running vs. parked behind the bulk cap, for the daemon's resource series and the tests that pin the
 * cap. Interactive git is never queued, so there is nothing to report for it.
 */
export const gitSpawnStats = (): { readonly activeBulk: number; readonly queuedBulk: number; readonly bulkSlots: number } => ({
    activeBulk,
    queuedBulk: waitingBulk.length,
    bulkSlots: BULK_SLOTS,
});

interface ForkedOptions {
    readonly maxBuffer: number;
    // Milliseconds before the command is ended; absent is no limit.
    readonly timeout?: number;
    readonly cwd?: string;
    // The command as an error names it; its first two words when absent.
    readonly label?: string;
    // Merged over the process's own environment, never in place of it.
    readonly env?: Readonly<Record<string, string>>;
    // Messages pinned to gettext's C locale (untranslatedEnv), for a command whose stderr is read rather than only
    // shown: every git, never tmux, whose server would hand the pin on to every shell it starts.
    readonly untranslated?: boolean;
    // Ends the command when aborted, wherever it was started from (child-run.ts).
    readonly signal?: AbortSignal;
    // Hears stderr as the command writes it. Started from this process instead of the forker, which answers once, at the end.
    readonly onStderr?: ((chunk: string) => void) | undefined;
}

// What every command this runner starts carries that the process's own environment must not: the sandbox daemon's ssh
// agent socket, which its own git signs through (a background fetch, a pull from the editor) and which every other child
// of the daemon would inherit from process.env. Set by the process that owns it; a call's own `env` still wins.
let ownEnv: Readonly<Record<string, string>> = {};
let syncedForChild: ChildProcess | undefined;
let syncedEnvSnapshot: Record<string, string | undefined> | undefined;
let syncedOwnEnv: Readonly<Record<string, string>> | undefined;

export const setRunnerEnv = (env: Readonly<Record<string, string>>): void => {
    ownEnv = env;
    syncedOwnEnv = undefined;
};

// Detects in-place mutations to process.env (e.g. in tests) with zero allocation in the steady state, and syncs the
// base env to the forker only when the child starts or something actually changed (instead of cloning and
// JSON-serializing ~80 process.env entries over IPC on all ~93,000 git calls per 12h).
const sameBaseEnv = (snapshot: Record<string, string | undefined>): boolean => {
    let count = 0;
    for (const key in process.env) {
        if (snapshot[key] !== process.env[key]) {
            return false;
        }
        count += 1;
    }
    return count === Object.keys(snapshot).length;
};

const syncForkerBaseEnv = (channel: ChildProcess): void => {
    if (syncedForChild === channel && syncedOwnEnv === ownEnv && syncedEnvSnapshot !== undefined && sameBaseEnv(syncedEnvSnapshot)) {
        return;
    }
    const snapshot: Record<string, string | undefined> = { ...process.env };
    const merged: Record<string, string | undefined> = { ...snapshot, ...ownEnv };
    const payload: ForkBaseEnv = { baseEnv: merged, untranslatedBaseEnv: untranslatedEnv(merged) };
    channel.send(payload, () => undefined);
    syncedForChild = channel;
    syncedEnvSnapshot = snapshot;
    syncedOwnEnv = ownEnv;
};

const eitherSignal = (own: AbortSignal | undefined, around: AbortSignal | undefined): AbortSignal | undefined =>
    own === undefined || around === undefined ? (own ?? around) : AbortSignal.any([own, around]);

const runForked = async (command: string, args: readonly string[], options: ForkedOptions): Promise<GitRun> => {
    const bounds = commandBounds();
    const signal = eitherSignal(options.signal, bounds?.signal);
    // Nothing starts once stopped.
    signal?.throwIfAborted();
    const label = options.label ?? [command, ...args.slice(0, 1)].join(" ");
    const limits = {
        maxBuffer: options.maxBuffer,
        ...(options.timeout !== undefined ? { timeout: Math.min(options.timeout, bounds?.limitMs ?? options.timeout) } : {}),
        ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    };
    const { onStderr } = options;
    const channel = onStderr === undefined ? residentForker() : undefined;
    return await new Promise<GitRun>((resolve, reject) => {
        let stop: () => void = () => undefined;
        const waiting: WaitingRun = {
            command: label,
            resolve: (value) => {
                signal?.removeEventListener("abort", stop);
                resolve(value);
            },
            reject: (error) => {
                signal?.removeEventListener("abort", stop);
                reject(error);
            },
        };
        if (channel === undefined) {
            const merged = { ...process.env, ...ownEnv, ...options.env };
            const env = options.untranslated === true ? untranslatedEnv(merged) : merged;
            const run = runChild(command, args, { ...limits, env, onStderr }, (end) => settleRun(label, end, waiting.resolve, waiting.reject));
            stop = run.stop;
            signal?.addEventListener("abort", stop, { once: true });
            return;
        }
        syncForkerBaseEnv(channel);
        const id = nextRequestId;
        nextRequestId += 1;
        const request: ForkRequest = {
            id,
            command,
            args,
            ...limits,
            ...(options.untranslated === true ? { untranslated: true } : {}),
            ...(options.env !== undefined ? { envOverrides: options.env } : {}),
        };
        // Asks the forker to end this request; the answer then arrives as `stopped`, once the command has exited.
        stop = () => {
            const kill: ForkKill = { kill: id };
            // A channel that cannot carry the kill is a dead forker, whose exit rejects this run anyway.
            channel.send(kill, () => undefined);
        };
        signal?.addEventListener("abort", stop, { once: true });
        inFlight.set(id, waiting);
        channel.channel?.ref?.();
        channel.send(request, (error) => {
            // The exit handler may already have rejected this id; settle/reject are then no-ops.
            if (error !== null) {
                settle(id);
                waiting.reject(error);
            }
        });
    });
};

// Holds a bulk slot for exactly as long as git runs, in one bracket with `finally`: a slot leaked here stalls agent-side
// git for good. A git that hangs gives its slot back when its limit ends it (limits.ts).
const runGitSlotted = async (
    command: string,
    args: readonly string[],
    env: Readonly<Record<string, string>> | undefined,
    bulk: boolean,
    unbounded: boolean,
    { signal, onStderr, timeout, label }: Pick<RunnerOptions, "signal" | "onStderr"> & Pick<ForkedOptions, "timeout" | "label">,
): Promise<GitRun> => {
    // Untranslated: git's refusals are classified by their English words (LOCK_CONTENTION, @intentic/sandbox's git.ts).
    const options: ForkedOptions = {
        maxBuffer: MAX_GIT_OUTPUT,
        untranslated: true,
        ...(env === undefined ? {} : { env }),
        ...(signal === undefined ? {} : { signal }),
        ...(timeout === undefined ? {} : { timeout }),
        ...(label === undefined ? {} : { label }),
        ...(onStderr === undefined ? {} : { onStderr }),
    };
    if (!bulk || unbounded) {
        return await runForked(command, args, options);
    }
    await acquireBulk();
    try {
        return await runForked(command, args, options);
    } finally {
        releaseBulk();
    }
};

// Every git call passes through this hook, covering callers that use `defaultGit` directly rather than a wrapped
// service. A callback, not a logger import, since this package is shared with the CLI.
interface GitObservation {
    readonly dir: string;
    readonly args: readonly string[];
    readonly ms: number;
    // Summed over attempts; `ms - execMs` is time outside git itself (slot queue, IPC hop, event-loop delay).
    readonly execMs: number;
    // 1 for a clean first-try run; higher means the lock-retry loop spun (LOCK_CONTENTION).
    readonly attempts: number;
    readonly failed: boolean;
    // False means every spawn pays the parent's page-table copy cost; a regression if seen in a dist run.
    readonly forked: boolean;
    // Callers parked behind the bulk cap when this one finished; always zero for an interactive call.
    readonly queueDepth: number;
}

// A git command as a log line may name it: every `-c` pair dropped, since its value is where a credential would ride
// (`http.extraheader`), a URL's user and password masked, and only the first three words kept, which hold the
// subcommand and leave out trailing pathspecs (which can be hundreds).
export const gitCommandLabel = (args: readonly string[]): string => {
    const words: string[] = [];
    for (let index = 0; index < args.length && words.length < 3; index += 1) {
        const arg = args[index]!;
        if (arg === "-c") {
            index += 1;
            continue;
        }
        words.push(arg.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, "$1"));
    }
    return words.join(" ");
};

let gitObserver: ((observation: GitObservation) => void) | undefined;

/**
 * Reports every subsequent git invocation to `observer`; the daemon sets this at boot, CLI and tests leave it unset.
 */
export const observeGitCommands = (observer: (observation: GitObservation) => void): void => {
    gitObserver = observer;
};

// A settle's status in flight, per checkout: the daemon's own git there waits it out rather than meeting its index.lock.
const settling = new Map<string, Promise<unknown>>();
// The daemon's own git running per checkout; a settle never starts over it.
const runningIn = new Map<string, number>();
// Every git this process ran since it started, by subcommand: the rate a resident git service is measured against.
const runsBySubcommand = new Map<string, number>();

export const gitRunCounts = (): Readonly<Record<string, number>> => Object.fromEntries(runsBySubcommand);

// Which operation each git run served: the innermost label around it, carried across awaits, timers and watchers. The
// count by subcommand says how much git the daemon spends; this says why, which a profile otherwise has to infer.
// A label is an ENTRY, who started the work (`http <route>`, `bg <loop>`), then at most one PART inside it, what is
// doing it (`turn.hook.PostToolUse:main-catch-up`), then ` › lock` when it ran holding a repo lock. Every word is one
// the code spells, never an id, a path or a sha, and a part replaces the part before it rather than stacking on it, so
// the count stays as small as the code and still adds up per entry.
const callerScope = new AsyncLocalStorage<string>();
const runsByCaller = new Map<string, number>();
// A run no labelled span encloses: a timer, a watcher reaction, anything not yet named. Also the entry of a part
// that ran outside every entry.
const UNLABELLED_GIT_CALLER = "unlabelled";
const GIT_CALLER_JOIN = " › ";

/** Names the entry: every git `run` starts, timers and watchers it arms included, files under `caller` alone. */
export const withGitCaller = <T>(caller: string, run: () => T): T => callerScope.run(caller, run);

export const currentGitCaller = (): string | undefined => callerScope.getStore();

/** `<label> › <tail>`, said once: a label already ending in the tail is left as it is, so nesting cannot grow it. */
export const gitCallerWith = (label: string | undefined, tail: string): string => {
    const head = label ?? UNLABELLED_GIT_CALLER;
    return head.endsWith(`${GIT_CALLER_JOIN}${tail}`) ? head : `${head}${GIT_CALLER_JOIN}${tail}`;
};

/** Names the part of the enclosing entry `run` is: `<entry> › <part>`, replacing whatever part was named before. */
export const withGitCallerPart = <T>(part: string, run: () => T): T => {
    const entry = (callerScope.getStore() ?? UNLABELLED_GIT_CALLER).split(GIT_CALLER_JOIN, 1)[0];
    return callerScope.run(gitCallerWith(entry, part), run);
};

/** Every step of `source` under `withGitCallerPart(part)`: an async generator's body resumes in whoever calls next(),
 *  so a label around the call that made the generator names none of its work. */
export async function* inGitCallerPart<T, R>(part: string, source: AsyncGenerator<T, R>): AsyncGenerator<T, R> {
    let finished = false;
    try {
        let step = await withGitCallerPart(part, () => source.next());
        while (step.done !== true) {
            // Only what the consumer threw in goes to the source; a throw from the source itself ends this loop.
            let advance: () => Promise<IteratorResult<T, R>>;
            try {
                const sent: unknown = yield step.value;
                advance = () => source.next(sent);
            } catch (error) {
                advance = () => source.throw(error);
            }
            step = await withGitCallerPart(part, advance);
        }
        finished = true;
        return step.value;
    } finally {
        // A consumer that stopped early: the source's own cleanup runs under the part too.
        if (!finished) {
            // SAFETY: an early return's value is the consumer's own, never read back through this wrapper.
            await withGitCallerPart(part, () => source.return(undefined as R));
        }
    }
}

// Cumulative since boot, by caller; a rate is the difference between two samples, as for gitRunCounts.
export const gitRunCallers = (): Readonly<Record<string, number>> => Object.fromEntries(runsByCaller);

interface RunnerOptions {
    readonly bulk: boolean;
    readonly globals: readonly string[];
    // Whether a run waits out a settle in its checkout; the settle's own run is the one that must not.
    readonly gated: boolean;
    readonly signal?: AbortSignal | undefined;
    readonly onStderr?: ((chunk: string) => void) | undefined;
}

const gitRunnerVia =
    (argv: readonly string[], { bulk, globals, gated, signal, onStderr }: RunnerOptions): GitRunner =>
    async (dir, args, env) => {
        const pending = gated ? settling.get(dir) : undefined;
        if (pending !== undefined) {
            await pending;
        }
        runningIn.set(dir, (runningIn.get(dir) ?? 0) + 1);
        const subcommand = subcommandOf(args) ?? "?";
        runsBySubcommand.set(subcommand, (runsBySubcommand.get(subcommand) ?? 0) + 1);
        const caller = callerScope.getStore() ?? UNLABELLED_GIT_CALLER;
        runsByCaller.set(caller, (runsByCaller.get(caller) ?? 0) + 1);
        try {
            return await runGit(argv, { bulk, globals, signal, onStderr }, dir, args, env);
        } finally {
            const left = (runningIn.get(dir) ?? 1) - 1;
            if (left === 0) {
                runningIn.delete(dir);
            } else {
                runningIn.set(dir, left);
            }
        }
    };

const runGit = async (
    argv: readonly string[],
    { bulk, globals, signal, onStderr }: Pick<RunnerOptions, "bulk" | "globals" | "signal" | "onStderr">,
    dir: string,
    args: readonly string[],
    env: Readonly<Record<string, string>> | undefined,
): Promise<{ readonly stdout: string; readonly stderr: string }> => {
    const [command, ...rest] = argv;
    // Classified from the caller's args, not the full command: politeGit's nice/ionice prefix isn't a verb.
    const verb = subcommandOf(args) ?? "";
    const hooks = globalsFor(globals, verb, env);
    const unbounded = UNBOUNDED.has(verb);
    // A repository's own hooks may run its whole test suite, and a run a person can stop is ended by that person.
    const limitMs = env?.[REPO_HOOKS_ENV] === "run" || signal !== undefined ? undefined : gitLimitMs(verb, READ_ONLY_GIT_VERBS.has(verb));
    const slotted = {
        signal,
        onStderr,
        label: `git ${gitCommandLabel(args)}`,
        ...(limitMs === undefined ? {} : { timeout: limitMs }),
    };
    const from = process.hrtime.bigint();
    // Summed across attempts, not overwritten by the last one; each retry is a real git run.
    let execMs = 0;
    // Called on success and on throw; a failing git's duration matters as much as a succeeding one's.
    const observe = (attempts: number, failed: boolean): void => {
        gitObserver?.({
            dir,
            args,
            ms: Number(process.hrtime.bigint() - from) / 1e6,
            execMs,
            attempts,
            failed,
            forked: forker !== undefined && onStderr === undefined,
            queueDepth: waitingBulk.length,
        });
    };
    for (let attempt = 1; ; attempt += 1) {
        try {
            // Checked per attempt, so a stop that lands while backing off index.lock starts nothing more.
            signal?.throwIfAborted();
            const output = await runGitSlotted(command!, [...rest, ...hooks.globals, "-C", dir, ...pathspecArgs(args)], hooks.env, bulk, unbounded, slotted);
            execMs += output.execMs;
            observe(attempt, false);
            return { stdout: output.stdout, stderr: output.stderr };
        } catch (error) {
            execMs += failedExecMs(error);
            // Every retry spent on a lock no running git holds and older than any write (locks.ts): it goes, once.
            if (attempt === RETRY_ATTEMPTS && isLockContention(error) && (await clearedStaleLock(dir, error))) {
                continue;
            }
            if (attempt >= RETRY_ATTEMPTS || !isLockContention(error) || signal?.aborted === true) {
                observe(attempt, true);
                reportGitFailure(dir, stderrOf(error));
                throw error;
            }
            // Outside the bulk slot (already released); a caller backing off index.lock isn't using the machine.
            await sleep(attempt * attempt * 50);
        }
    }
};

export const defaultGit: GitRunner = gitRunnerVia(["git"], { bulk: false, globals: GIT_GLOBAL_ARGS, gated: true });

// `defaultGit` that dies with `signal`: aborting kills the git it is running (SIGTERM, which git answers by removing
// its own index.lock) and refuses to start another. For a long write a person can stop, a stage-all over a dependency
// tree or a commit run; it still forks from the resident child, which kills on the runner's behalf (ForkKill).
export const cancellableGit = (signal: AbortSignal): GitRunner =>
    gitRunnerVia(["git"], { bulk: false, globals: GIT_GLOBAL_ARGS, gated: true, signal });

// `defaultGit` for a transfer someone is watching: `onStderr` hears what git says as it says it, which with `--progress` is
// how far a download is, long before the command ends.
export const narratedGit = (onStderr: (chunk: string) => void): GitRunner =>
    gitRunnerVia(["git"], { bulk: false, globals: GIT_GLOBAL_ARGS, gated: true, onStderr });

// Git behind `nice`/`ionice`. Falls back to plain git of the same class if they are missing (e.g. macOS dev); failing to
// start is worse than competing.
const demotedGit = (priority: readonly string[], bulk: boolean): GitRunner => {
    const demoted = gitRunnerVia([...priority, "git"], { bulk, globals: GIT_GLOBAL_ARGS, gated: true });
    const plain = gitRunnerVia(["git"], { bulk, globals: GIT_GLOBAL_ARGS, gated: true });
    return async (dir, args, env) => {
        try {
            return await demoted(dir, args, env);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                return await plain(dir, args, env);
            }
            throw error;
        }
    };
};

// A status that may write back the index it refreshed, as a plain `git status` does: here only ever a copy of one.
const settlingGit: GitRunner = gitRunnerVia(["git"], { bulk: false, globals: GIT_CONFIG_ARGS, gated: false });

// Past the second boundary, for the kernel's coarse file clock.
const SETTLE_MARGIN_MS = 50;

/**
 * Git compares an entry's mtime with its index file's own in whole seconds: a file written in the second its index
 * was is "racily clean", and every status re-reads it until the index is written again from a later second. A fresh
 * checkout holds thousands (1,824 in this repository: 357 ms a status, against 34 ms settled), and the daemon's own
 * `--no-optional-locks` statuses never write. This is one status that may, run once the current second is over; it
 * answers false when it wrote nothing: the daemon's own git is busy in that checkout, or another git wrote or holds its
 * index.
 */
export const settleIndex = async (dir: string): Promise<boolean> => {
    await sleep(1000 - (Date.now() % 1000) + SETTLE_MARGIN_MS);
    if (runningIn.has(dir) || settling.has(dir)) {
        return false;
    }
    const run = settleOnCopy(settlingGit, dir);
    const done = run.then(
        () => settling.delete(dir),
        () => settling.delete(dir),
    );
    settling.set(dir, done);
    return run;
};

// CPU/IO demoted (nice +10, ionice best-effort) for bulk agent work.
export const politeGit: GitRunner = demotedGit(["nice", "-n", "10", "ionice", "-c", "2", "-n", "7"], true);

/**
 * For work nobody waits for: behind every other process for the CPU, and in no bulk slot, so its caller runs one at a time.
 * Best-effort for IO, never `idle`: a write of git's holds up the filesystem's journal and everybody's fsync with it, and
 * mq-deadline may leave an idle one waiting ten seconds.
 */
export const idleGit: GitRunner = demotedGit(["nice", "-n", "19", "ionice", "-c", "2", "-n", "7"], false);
