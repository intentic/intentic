import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { type Diagnostic, type DiagReport, parseCompilerOutput } from "./report.js";
import { compilerExePath } from "./compiler.js";

// One check is one run of the native compiler over one tsconfig project; nothing stays resident between checks.
// Refuses rather than reporting diagnostics from a half-loaded program; .vue imports go unchecked, not falsely broken.

// The nearest tsconfig.json above a file is its project. A test file (`*.test.ts`) uses the sibling tsconfig.test.json
// when present, since the build config excludes test files.
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
export const findTsconfig = (fromPath: string): string | undefined => {
    const file = resolve(fromPath);
    for (let dir = dirname(file); ;) {
        const candidate = join(dir, "tsconfig.json");
        if (existsSync(candidate)) {
            const tests = join(dir, "tsconfig.test.json");
            return TEST_FILE.test(file) && existsSync(tests) ? tests : candidate;
        }
        const parent = dirname(dir);
        if (parent === dir) {
            return undefined;
        }
        dir = parent;
    }
};

// Where the check runs when this process is not already there; an entered check reaches an anchored turn's own mount
// namespace.
export interface CheckPlacement {
    readonly enter: (command: string, args: readonly string[]) => { readonly command: string; readonly args: readonly string[] };
}

// How one compiler run is bounded, which only its caller can say: the post-edit hook holds an edit until the check
// answers, while `lsp diag` was asked for its verdict and waits its turn for one.
export interface RunLimits {
    // How long the run may take, a queued run's wait included, before it is killed and refused.
    readonly timeoutMs?: number;
    // The sandbox's heavy-command queue the run starts behind (queue.ts).
    readonly queue?: QueuedRun | undefined;
}

export interface QueuedRun {
    // What the compiler's own command line follows: queue-run, then its flags and its `--`.
    readonly command: string;
    readonly args: readonly string[];
    // Where what the queue says while the run waits goes, as it says it.
    readonly say: (text: string) => void;
}

// What queue-run exits with when it did not start the command at all (memory-room's floor, heavy-rules.cjs
// QUEUE_SKIPPED_EXIT_CODE): no verdict, and not a compiler crash either.
const NOT_STARTED = 75;

// The post-edit hook's limit, the default: every edit waits on the run, so one that has not answered by then is refused
// rather than held.
const RUN_TIMEOUT_MS = 30_000;

// TS codes for a module-shape error from an unresolved or shimmed .vue import.
const VUE_MODULE_SHAPE = new Set([2305, 2306, 2307, 2613, 2614]);
const namesVueModule = (message: string): boolean => /['"][^'"]*\.vue['"]/.test(message);

// TS codes for a program whose type foundations (a types entry, global types) failed to load, not code faults.
const UNLOADED_FOUNDATIONS = new Set([2318, 2468, 2688]);

// TS codes for a missing-name error; phantom, not real, when the types sit only in a parent node_modules/@types.
const MISSING_TYPE_DEFINITIONS = new Set([2580, 2582, 2584, 2591]);

const typesAbove = (fromDir: string): boolean => {
    for (let dir = resolve(fromDir); ;) {
        if (existsSync(join(dir, "node_modules", "@types"))) {
            return true;
        }
        const parent = dirname(dir);
        if (parent === dir) {
            return false;
        }
        dir = parent;
    }
};

// The compiler's verdict (exit 0 is a clean program, 1 or 2 one with errors: TypeScript 7.1 answers 2 where 7.0 answered
// 1), or a process-level fault (could not spawn, did not finish, crashed) that is no verdict at all.
type RunResult = { readonly output: string; readonly code: 0 | 1 | 2 } | { readonly failure: string };

// How the Go runtime opens what it says of a crash. A crash exits 2 as a program with errors does, so this is what tells
// them apart; stderr merely having text does not, since a queued run's holds what the queue said too.
const GO_CRASH = /^(?:panic|fatal error|runtime): /m;

// The head of what a process printed, enough to name a fault without relaying a whole stack.
const headOf = (text: string): string => text.trim().split("\n").slice(0, 5).join("\n");

interface Launch {
    readonly command: string;
    readonly args: readonly string[];
    readonly cwd: string;
}

// The command line one run starts: the compiler, entered into a turn's namespace when placed, behind the queue when
// queued, which starts first in the same directory and becomes the compiler once it lets the run in.
const launchOf = (exe: string, args: readonly string[], cwd: string, placement: CheckPlacement | undefined, queue: QueuedRun | undefined): Launch => {
    // Paths are relative to the compiler's cwd; an entered run sets it via `env -C`.
    const entered = placement?.enter("/usr/bin/env", ["-C", cwd, exe, ...args]);
    const run: Launch = entered === undefined ? { command: exe, args, cwd } : { ...entered, cwd: process.cwd() };
    return queue === undefined ? run : { command: queue.command, args: [...queue.args, run.command, ...run.args], cwd: run.cwd };
};

interface Ended {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly timedOut: boolean;
    readonly output: string;
    readonly stderr: string;
}

// What a run that ended said: the compiler's verdict, or a fault that is none.
const verdictOf = (ended: Ended, timeoutMs: number, queued: boolean): RunResult => {
    const { code, signal, output, stderr } = ended;
    if (signal !== null) {
        return { failure: ended.timedOut ? `the checker did not answer within ${String(Math.round(timeoutMs / 1000))}s` : `the checker was killed by ${signal}` };
    }
    // allow(dependency-text): the Go runtime's crash, whose exit status is TypeScript 7.1's own for errors; worded otherwise, it is refused unless errors it had already printed parse.
    if (code === 0 || code === 1 || (code === 2 && !GO_CRASH.test(stderr))) {
        return { output, code };
    }
    if (queued && code === NOT_STARTED) {
        const why = stderr.trim().split("\n").at(-1) ?? "";
        return { failure: `the sandbox's queue did not start the checker${why === "" ? "" : `: ${why}`}` };
    }
    // A crash may have printed part of the program's diagnostics: none of it is a verdict.
    const said = headOf(stderr) || headOf(output);
    return { failure: `the checker exited with code ${String(code)}${said === "" ? "" : `: ${said}`}` };
};

// Variables laid over this process's environment for the run (and so for whatever it is entered or queued through):
// the sandbox's post-edit hook names whose edit a run checks, which is what its memory and CPU are counted against.
export type RunEnv = Readonly<Record<string, string>>;

// Runs the compiler to completion at lowered priority, since a check must lose to the control plane under contention.
const runCompiler = (
    args: readonly string[],
    cwd: string,
    placement: CheckPlacement | undefined,
    limits: RunLimits,
    env: RunEnv | undefined,
): Promise<RunResult> =>
    new Promise((settle) => {
        let exe: string;
        try {
            exe = compilerExePath();
        } catch (error) {
            settle({ failure: errorMessage(error) });
            return;
        }
        const timeoutMs = limits.timeoutMs ?? RUN_TIMEOUT_MS;
        const { queue } = limits;
        const launch = launchOf(exe, args, cwd, placement, queue);
        const child = spawn(launch.command, [...launch.args], {
            cwd: launch.cwd,
            stdio: ["ignore", "pipe", "pipe"],
            env: env === undefined ? process.env : { ...process.env, ...env },
        });
        if (child.pid !== undefined) {
            try {
                os.setPriority(child.pid, 10);
            } catch {
                // EPERM/ESRCH, the check just runs undemoted.
            }
        }
        let output = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
            output += chunk;
        });
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
            stderr += chunk;
            queue?.say(chunk);
        });
        let timedOut = false;
        // Its pipes are let go too: something it started (queue-run's gate, a shell's child) would hold them open, and the
        // run would not end until that did.
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
            child.stdout.destroy();
            child.stderr.destroy();
        }, timeoutMs);
        child.on("error", (error) => {
            clearTimeout(timer);
            settle({ failure: error.message });
        });
        child.on("close", (code, signal) => {
            clearTimeout(timer);
            settle(verdictOf({ code, signal, timedOut, output, stderr }, timeoutMs, queue !== undefined));
        });
    });

const refusal = (files: readonly string[], reason: string): DiagReport => ({
    diagnostics: [],
    unavailable: files.map((file) => ({ file, reason })),
});

// Reason this run's diagnostics can't be trusted, or undefined when they can.
// Checked before relaying any diagnostic: a half-loaded program's diagnostics are confident, specific, and wrong.
const unusableReason = (diagnostics: readonly Diagnostic[], tsconfigPath: string | undefined, projectDir: string): string | undefined => {
    for (const d of diagnostics) {
        if (d.category !== "error") {
            continue;
        }
        // No location, or a location in the config file itself, means the config chain failed to load.
        if (d.file === "" || (tsconfigPath !== undefined && resolve(d.file) === resolve(tsconfigPath))) {
            return d.message;
        }
        if (UNLOADED_FOUNDATIONS.has(d.code)) {
            return d.message;
        }
        if (MISSING_TYPE_DEFINITIONS.has(d.code) && typesAbove(projectDir)) {
            return (
                "the checker could not load type definitions that sit in a parent node_modules/@types " +
                "(the native compiler does not auto-include those): run the package's own type-check for a verdict"
            );
        }
    }
    return undefined;
};

// Diagnostics for `files` from one compiler run over the whole project, filtered to those files.
// Cross-file breakage on `files` still surfaces, since the whole program was checked to answer.
export const checkProject = async (
    tsconfigPath: string | undefined,
    files: readonly string[],
    placement: CheckPlacement | undefined,
    limits: RunLimits = {},
    env?: RunEnv,
): Promise<DiagReport> => {
    const projectDir = dirname(tsconfigPath ?? files[0] ?? ".");
    const args = tsconfigPath === undefined ? ["--noEmit", "--pretty", "false", ...files] : ["--noEmit", "--pretty", "false", "-p", tsconfigPath];
    const run = await runCompiler(args, projectDir, placement, limits, env);
    if ("failure" in run) {
        return refusal(files, run.failure);
    }
    const all = parseCompilerOutput(run.output, projectDir);
    // Any other exit than 0 says errors exist; if none parsed, the output format moved under the parser and every file would read clean.
    if (run.code !== 0 && !all.some((d) => d.category === "error")) {
        const said = headOf(run.output);
        return refusal(files, `the checker reported errors in a form this reader does not parse${said === "" ? "" : `: ${said}`}`);
    }
    const reason = unusableReason(all, tsconfigPath, projectDir);
    if (reason !== undefined) {
        return refusal(files, reason);
    }
    const asked = new Set(files.map((file) => resolve(file)));
    const diagnostics = all.filter(
        (d) => asked.has(resolve(d.file)) && !(VUE_MODULE_SHAPE.has(d.code) && namesVueModule(d.message)) && d.category !== "suggestion",
    );
    return { diagnostics, unavailable: [] };
};
