import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { errorMessage } from "@intentic/base/errors";
import { plural } from "@intentic/base/format";
import { writeFileAtomicSync } from "@intentic/base/fs";
import { bunPath } from "./bun.js";
import { openCheckState } from "./check-state.js";
import { above, installedVersion, type Project } from "./project.js";
import { type CheckerOutput, type Diagnostic, parseCheckerOutput } from "./report.js";
import { fastVueIdentity, type VueToolchain } from "./vue/codegen.js";
import { openPlaceCache, placeCacheKey, type PlacedDiagnostic } from "./vue/place-cache.js";

// One check is one `bun check` over one tsconfig project, the whole of it: what a change breaks is in the files that
// import it as often as in its own. Nothing stays resident between checks. A project without Vue keeps what the last
// check worked out (check-state.ts); one with Vue is read through a content mapper (vue/mapper.ts), for which bun keeps
// no state, so it is checked from nothing every time.
// Measured 2026-12-26 beside what ran before: `_sandbox/sandbox` (7,900 files), native `tsc` 50 CPU-seconds and 2.9 GiB,
// now 24 and 0.8 GiB from nothing and 10 and 0.8 GiB after a change 840 files import; `_editor/web` (8,500 files),
// vue-tsc 5 minutes and 7.6 GiB, now 25 to 35 seconds and 1.3 GiB, with the same 212 errors on 139 changed files.
// Refuses rather than reporting diagnostics from a half-loaded program; without a mapper, .vue imports go unchecked, not
// falsely broken.

// Where the check runs when this process is not already there; an entered check reaches an anchored turn's own mount
// namespace.
export interface CheckPlacement {
    readonly enter: (command: string, args: readonly string[]) => { readonly command: string; readonly args: readonly string[] };
}

// How one run is bounded, which only its caller can say: the turn-end check holds a turn until it answers, while
// `lsp diag` was asked for its verdict and waits its turn for one.
export interface RunLimits {
    // How long the run may take, a queued run's wait included, before it is killed and refused.
    readonly timeoutMs?: number;
    // The sandbox's heavy-command queue the run starts behind (queue.ts).
    readonly queue?: QueuedRun | undefined;
}

export interface QueuedRun {
    // What the checker's own command line follows: queue-run, then its flags and its `--`.
    readonly command: string;
    readonly args: readonly string[];
    // Where what the queue says while the run waits goes, as it says it.
    readonly say: (text: string) => void;
}

// Variables laid over this process's environment for the run (and so for whatever it is entered or queued through):
// the sandbox's turn-end check names whose edit a run checks, which is what its memory and CPU are counted against.
export type RunEnv = Readonly<Record<string, string>>;

export interface RunSite {
    readonly placement?: CheckPlacement | undefined;
    readonly limits?: RunLimits | undefined;
    readonly env?: RunEnv | undefined;
}

export type ProjectCheck =
    | {
          // Every error and warning of the project.
          readonly diagnostics: readonly Diagnostic[];
          // The files it is made of.
          readonly files: ReadonlySet<string>;
          // True when a syntax error stopped the checker before it looked at types.
          readonly syntaxOnly: boolean;
          readonly ms: number;
      }
    | { readonly failure: string };

// What queue-run exits with when it did not start the command at all (memory-room's floor, heavy-rules.cjs
// QUEUE_SKIPPED_EXIT_CODE): no verdict, and not a crash either.
const NOT_STARTED = 75;

// The default limit, for a caller that names none.
const RUN_TIMEOUT_MS = 30_000;

// Of a machine several conversations share.
const THREADS = Math.min(4, os.availableParallelism());

// TS codes for a module-shape error from an unresolved .vue import.
const VUE_MODULE_SHAPE = new Set([2305, 2306, 2307, 2613, 2614]);
const namesVueModule = (message: string): boolean => /['"][^'"]*\.vue['"]/u.test(message);

// TS codes for a program whose type foundations (a types entry, global types) failed to load, not code faults.
const UNLOADED_FOUNDATIONS = new Set([2318, 2468, 2688]);

// TS codes for a name that a package of type definitions declares (`process`, `describe`). TypeScript before 6 takes in every
// `@types` package it finds; the checker, as TypeScript has since, only those a tsconfig names. So in a project of the
// older kind that has some installed, such an error is this checker's and not the code's.
const MISSING_TYPE_DEFINITIONS = new Set([2580, 2582, 2584, 2591]);
const takesInAllTypes = (dir: string): boolean =>
    Number(installedVersion(dir, "typescript")?.split(".")[0] ?? 0) < 6 &&
    above(dir, (at) => existsSync(join(at, "node_modules", "@types")) || undefined) === true;

// TS codes for a component the mapper could not give the checker: its file and what imports it were not checked.
const UNMAPPED_COMPONENT = new Set([18069, 18070]);

// What the checker says on stderr after its last word on the program: what it stopped at, and its totals.
const STOPPED_AT_SYNTAX = /^note: Stopped before type checking/mu;
const TOTALS = /^(?:✓ |Found |note: )/u;

// The head of what a process printed, enough to name a fault without relaying a whole stack.
const headOf = (text: string): string => text.trim().split("\n").slice(0, 5).join("\n");

interface Launch {
    readonly command: string;
    readonly args: readonly string[];
    readonly cwd: string;
}

// The command line one run starts: the checker, entered into a turn's namespace when placed, behind the queue when
// queued, which starts first in the same directory and becomes the checker once it lets the run in.
const launchOf = (exe: string, args: readonly string[], cwd: string, placement: CheckPlacement | undefined, queue: QueuedRun | undefined): Launch => {
    // Paths are relative to the checker's cwd; an entered run sets it via `env -C`.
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

type RunResult =
    { readonly output: string; readonly stderr: string; readonly clean: boolean } | { readonly failure: string; readonly crashed: boolean };

// What a run that ended said: the checker's verdict (exit 0 is a clean program, 1 one with errors), or a fault that is none.
const verdictOf = ({ code, signal, output, stderr, timedOut }: Ended, timeoutMs: number, queued: boolean): RunResult => {
    if (signal !== null) {
        return {
            failure: timedOut ? `the checker did not answer within ${String(Math.round(timeoutMs / 1000))}s` : `the checker was killed by ${signal}`,
            crashed: !timedOut,
        };
    }
    if (code === 0 || code === 1) {
        return { output, stderr, clean: code === 0 };
    }
    if (queued && code === NOT_STARTED) {
        const why = stderr.trim().split("\n").at(-1) ?? "";
        return { failure: `the sandbox's queue did not start the checker${why === "" ? "" : `: ${why}`}`, crashed: false };
    }
    // A crash may have printed part of the program's diagnostics: none of it is a verdict.
    const said = headOf(stderr) || headOf(output);
    return { failure: `the checker exited with code ${String(code)}${said === "" ? "" : `: ${said}`}`, crashed: true };
};

// The queue's words as it says them, never the checker's totals after them.
const relay = (say: (text: string) => void): ((chunk: string) => void) => {
    let over = false;
    return (chunk) => {
        const lines = chunk.split(/(?<=\n)/u);
        const end = lines.findIndex((line) => TOTALS.test(line));
        if (!over && end !== 0) {
            say((end === -1 ? lines : lines.slice(0, end)).join(""));
        }
        over ||= end !== -1;
    };
};

// Runs the checker to completion at lowered priority, since a check must lose to the control plane under contention.
const runChecker = (args: readonly string[], cwd: string, { placement, limits = {}, env }: RunSite): Promise<RunResult> =>
    new Promise((settle) => {
        const timeoutMs = limits.timeoutMs ?? RUN_TIMEOUT_MS;
        const { queue } = limits;
        const launch = launchOf(
            bunPath(),
            ["check", "--no-script", "--all", "--pretty", "false", "--noEmit", "--listFiles", "--threads", String(THREADS), ...args],
            cwd,
            placement,
            queue,
        );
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
        const say = queue === undefined ? undefined : relay(queue.say);
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
            output += chunk;
        });
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
            stderr += chunk;
            say?.(chunk);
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
            settle({ failure: error.message, crashed: false });
        });
        child.on("close", (code, signal) => {
            clearTimeout(timer);
            settle(verdictOf({ code, signal, timedOut, output, stderr }, timeoutMs, queue !== undefined));
        });
    });

// Reason this run's diagnostics can't be trusted, or undefined when they can.
// Checked before relaying any diagnostic: a half-loaded program's diagnostics are confident, specific, and wrong.
const unusableReason = (
    { diagnostics, files }: CheckerOutput,
    clean: boolean,
    cwd: string,
    tsconfig: string | undefined,
    stdout: string,
): string | undefined => {
    const errors = diagnostics.filter((d) => d.category === "error");
    // No location, or a location in the config file itself, means the config chain failed to load.
    const unloaded = errors.find(
        (d) => d.file === "" || resolve(d.file) === tsconfig || UNLOADED_FOUNDATIONS.has(d.code) || UNMAPPED_COMPONENT.has(d.code),
    );
    if (unloaded !== undefined) {
        return unloaded.message;
    }
    if (errors.some((d) => MISSING_TYPE_DEFINITIONS.has(d.code)) && takesInAllTypes(cwd)) {
        return "its TypeScript takes in every installed @types package and this checker only those the tsconfig names, so names they declare are missing here";
    }
    // Errors announced and none parsed, or no word on what was checked: the output moved under the parser, and every file
    // would read clean.
    const said = headOf(stdout);
    if (!clean && errors.length === 0) {
        return `the checker reported errors in a form this reader does not parse${said === "" ? "" : `: ${said}`}`;
    }
    return files.size === 0 ? `the checker did not say what it checked${said === "" ? "" : `: ${said}`}` : undefined;
};

const judge = (run: RunResult, cwd: string, tsconfig: string | undefined, started: number): ProjectCheck => {
    if ("failure" in run) {
        return { failure: run.failure };
    }
    const parsed = parseCheckerOutput(run.output, cwd);
    const reason = unusableReason(parsed, run.clean, cwd, tsconfig, run.output);
    return reason === undefined
        ? {
              diagnostics: parsed.diagnostics.filter(
                  (d) => d.category !== "suggestion" && !(VUE_MODULE_SHAPE.has(d.code) && namesVueModule(d.message)),
              ),
              files: parsed.files,
              syntaxOnly: STOPPED_AT_SYNTAX.test(run.stderr),
              ms: Date.now() - started,
          }
        : { failure: reason };
};

const checkPlain = async (tsconfig: string, site: RunSite): Promise<ProjectCheck> => {
    const cwd = dirname(tsconfig);
    const state = openCheckState(tsconfig);
    const started = Date.now();
    try {
        const run = await runChecker(["-p", tsconfig, ...state.args], cwd, site);
        if (!("failure" in run)) {
            state.keep();
        } else if (run.crashed) {
            state.distrust();
        }
        return judge(run, cwd, tsconfig, started);
    } finally {
        state.discard();
    }
};

// This file runs compiled (dist/) under node and from its source under bun, and the scripts it starts beside it do too.
const scriptAt = (path: string): string => fileURLToPath(new URL(`./${path}${import.meta.url.endsWith(".ts") ? ".ts" : ".js"}`, import.meta.url));

const PLACED_MAX_BYTES = 256 * 1024 * 1024;

// The package's own tsconfig read through the mapper, inside the package, so the type roots and node_modules resolve from
// where the package's config does. Named by what it says, so every run of one project shares it and it stays: a run's own
// would give each run another command line, and the queue prices a run by what its line took last time. The directory
// ignores itself (`.gitignore`), whatever the repository ignores.
const writeVueConfig = (tsconfig: string, vue: VueToolchain): string => {
    const contentMapper = { exec: [bunPath(), scriptAt("vue/mapper")], extensions: [".vue"], dynamicConfig: true };
    const files = {
        [join("mapper", "package.json")]: JSON.stringify({ name: "intentic-vue-mapper", version: "1.0.0", typescript: { contentMapper } }),
        "tsconfig.json": JSON.stringify({
            extends: tsconfig,
            contentMappers: [{ package: "./mapper", options: vue }],
            compilerOptions: { noEmit: true, composite: false, incremental: false, tsBuildInfoFile: null },
        }),
    };
    const root = join(dirname(tsconfig), ".cache", "lsp");
    const dir = join(root, createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 12));
    const write = (path: string, text: string): void => {
        if (!existsSync(path)) {
            mkdirSync(dirname(path), { recursive: true });
            writeFileAtomicSync(path, text);
        }
    };
    write(join(root, ".gitignore"), "*\n");
    for (const [name, text] of Object.entries(files)) {
        write(join(dir, name), text);
    }
    return join(dir, "tsconfig.json");
};

// A component's errors, moved from the code generated for it to where vue-tsc would report them (vue/place.ts).
const placed = (vue: VueToolchain, diagnostics: readonly Diagnostic[], env: RunEnv | undefined, timeoutMs: number): Promise<readonly Diagnostic[]> =>
    new Promise((settle, fail) => {
        const options = { env: { ...process.env, ...env }, maxBuffer: PLACED_MAX_BYTES, timeout: timeoutMs };
        const child = execFile(bunPath(), [scriptAt("vue/place")], options, (error, stdout) => {
            if (error !== null) {
                fail(
                    error.killed === true
                        ? new Error("the checker finished, but finding its errors' places in the components did not within the time left", {
                              cause: error,
                          })
                        : error,
                );
                return;
            }
            // SAFETY: place.ts of the same build prints a Diagnostic[].
            settle(JSON.parse(stdout) as readonly Diagnostic[]);
        });
        // A child gone before it read its input is told by its exit, above.
        child.stdin?.on("error", () => {});
        child.stdin?.end(JSON.stringify({ vue, diagnostics }));
    });

const stripFile = ({ file: _file, ...rest }: Diagnostic): PlacedDiagnostic => rest;

// Places only the `.vue` files whose (content, raw diagnostics) missed the placement cache; on a clean `_editor/web`
// check every Volar-suppressed error hits the cache and `vue/place.ts` is not spawned at all.
const placedCached = async (
    vue: VueToolchain,
    inComponents: readonly Diagnostic[],
    env: RunEnv | undefined,
    timeoutMs: number,
): Promise<readonly Diagnostic[]> => {
    const identity = fastVueIdentity(vue);
    if (identity === undefined) {
        return await placed(vue, inComponents, env, timeoutMs);
    }
    const byFile = new Map<string, Diagnostic[]>();
    for (const diagnostic of inComponents) {
        const list = byFile.get(diagnostic.file);
        if (list === undefined) {
            byFile.set(diagnostic.file, [diagnostic]);
        } else {
            list.push(diagnostic);
        }
    }
    const cache = openPlaceCache(identity);
    const results = new Map<string, readonly Diagnostic[]>();
    const missed: { readonly file: string; readonly key: string | undefined; readonly diags: readonly Diagnostic[] }[] = [];
    for (const [file, diags] of byFile) {
        let key: string | undefined;
        try {
            key = placeCacheKey(readFileSync(file), diags);
        } catch {
            // unreadable file falls through to place.ts
        }
        const hit = key === undefined ? undefined : cache.get(key);
        if (hit !== undefined) {
            results.set(
                file,
                hit.map((item) => ({ file, ...item })),
            );
        } else {
            missed.push({ file, key, diags });
        }
    }
    if (missed.length > 0) {
        const computed = await placed(
            vue,
            missed.flatMap((entry) => entry.diags),
            env,
            timeoutMs,
        );
        const computedByFile = new Map<string, Diagnostic[]>();
        for (const diagnostic of computed) {
            const list = computedByFile.get(diagnostic.file);
            if (list === undefined) {
                computedByFile.set(diagnostic.file, [diagnostic]);
            } else {
                list.push(diagnostic);
            }
        }
        for (const { file, key } of missed) {
            const list = computedByFile.get(file) ?? [];
            results.set(file, list);
            if (key !== undefined) {
                cache.put(key, list.map(stripFile));
            }
        }
        cache.save();
    }
    return [...byFile.keys()].flatMap((file) => results.get(file) ?? []);
};

// The run's errors as vue-tsc would report them: those of components moved, and the ones it keeps to itself left out.
const asVueTsc = async (
    check: Exclude<ProjectCheck, { failure: string }>,
    vue: VueToolchain,
    env: RunEnv | undefined,
    timeoutMs: number,
): Promise<ProjectCheck> => {
    const inComponents = check.diagnostics.filter((d) => d.file.endsWith(".vue"));
    if (inComponents.length === 0) {
        return check;
    }
    const diagnostics = [...check.diagnostics.filter((d) => !d.file.endsWith(".vue")), ...(await placedCached(vue, inComponents, env, timeoutMs))];
    if (check.syntaxOnly && diagnostics.length === 0) {
        // The checker stopped at an error in the generated code that vue-tsc itself keeps quiet about: no types were read.
        const files = [...new Set(inComponents.map((d) => d.file))];
        return {
            failure: `the code generated for ${plural(files.length, "component")} does not parse (${files.slice(0, 3).join(", ")}), so no types were checked`,
        };
    }
    return { ...check, diagnostics };
};

const checkVue = async (tsconfig: string, vue: VueToolchain, site: RunSite): Promise<ProjectCheck> => {
    const cwd = dirname(tsconfig);
    const config = writeVueConfig(tsconfig, vue);
    const started = Date.now();
    const check = judge(await runChecker(["-p", config, "--runExternalCode"], cwd, site), cwd, config, started);
    if ("failure" in check) {
        return check;
    }
    // What the check left of the caller's limit; zero would mean none.
    const timeoutMs = Math.max(1, (site.limits?.timeoutMs ?? RUN_TIMEOUT_MS) - (Date.now() - started));
    return { ...(await asVueTsc(check, vue, site.env, timeoutMs)), ms: Date.now() - started };
};

/** What the checker says of one project, or why it said nothing that can be trusted. */
export const checkProject = async ({ tsconfig, vue }: Project, site: RunSite = {}): Promise<ProjectCheck> => {
    // An entered run's files are another namespace's, where this process can write no config: its components go unread.
    if (vue === undefined || site.placement !== undefined) {
        return await checkPlain(tsconfig, site);
    }
    if ("unsupported" in vue) {
        return { failure: vue.unsupported };
    }
    try {
        return await checkVue(tsconfig, vue, site);
    } catch (error) {
        return { failure: errorMessage(error) };
    }
};

/** Files under no tsconfig, checked together against the compiler's defaults. */
export const checkLoose = async (files: readonly string[], site: RunSite = {}): Promise<ProjectCheck> => {
    const cwd = dirname(resolve(files[0] ?? "."));
    return judge(await runChecker([...files], cwd, site), cwd, undefined, Date.now());
};
