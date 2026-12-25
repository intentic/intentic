import { extname } from "node:path";
import { type CheckPlacement, diagnose, type RunLimits } from "@intentic/lsp/client";
import type { HookCallbackMatcher, HookEvent, HookInput, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { fromWorktree, inWorktree, type TurnPlacement } from "../../conversations/worktrees/isolation.js";
import { namespaceTargetOf, nsenterArgv } from "../../workload/namespace-entry.js";
import { modulesNear, type NearbyModules } from "../../workspace/deps/dependency-drift.js";
import type { ShellEditTracker } from "../tools/agent-shell-edits.js";
import { EDIT_TOOLS, editedPath } from "../../rules/edit-tools.js";
import { PYTHON_EXTENSIONS, PYTHON_UNAVAILABLE_NOTE, runPythonDiag } from "./python/python-diagnostics.js";
import { namedHook } from "../run/hook-timing.js";
import { ownerStamp } from "../../seams/workload-stamp.js";
import { opt } from "../../opt.js";
import { QUEUE_RUN_BIN, queueRunEnabled } from "../../workload/heavy-commands.js";
import { checkOutcome, provesKind } from "./agent-verification.js";

/* WHAT THE DAEMON CHECKS OF AN AGENT'S EDITS, AND WHEN (2026-12-15).

   Per edit, only what is cheap: a `.py` file's ruff/pyright, and the repositories' `file.edited` reviewers (a one-file
   lint). The TypeScript check is NOT per edit any more. It compiled the edited file's whole tsconfig project on every
   Edit/Write and on every file a Bash command wrote: over two weeks ~6,000 compiles, 4.8-7.1 GB each on
   `_sandbox/sandbox`, up to five at once across conversations, unqueued; it froze the sandbox (10:31 that day: three
   at once, 10 GB, 950% CPU) and kept agents waiting ~42,000 s in all. What it bought: 82% of what it found the agent's
   own typecheck later in the same turn found too, and about three real errors a day nothing else would have caught
   before the turn ended. The weekly harness ledger (`_tools/scripts/ledger/ledger.mjs`) re-measures these figures,
   and what each check costs and catches now.

   So it runs once, as the turn ends (`turnEnd`, said from the Stop hook beside the repositories' turn checks,
   turn-checks.ts), over every TypeScript file the turn changed by an edit call or a command, one compiler run per
   project, behind the sandbox's heavy-command queue and its memory gate, stamped as the conversation's work. And not
   at all when the agent already ran a typecheck that passed after its last change: it has its answer. */

// TypeScript-checked extensions; a python file goes to the other checker, anything else isn't checked here.
const CHECKED_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

// Bounds the feedback so a cascading break can't flood the transcript: errors only, first lines, capped chars.
const MAX_LINES = 20;
const MAX_CHARS = 4_000;
// How many changed files one turn-end check names to the compiler: past this the turn rewrote a package, and its own
// typecheck or CI is the check that answers for it.
const TURN_FILES = 60;
// Paths a command writes that are no one's source: build output, installed trees, caches. 2026-12-15: every control-byte
// finding the per-command review made was a `.rlib` or a `dist` file.
const GENERATED = /(^|\/)(node_modules|dist|build|target|\.cache|coverage|\.turbo)\//u;

// How long the turn-end check may take, its wait in the queue included; under the 180 s a Stop gives every check.
const TURN_END_TIMEOUT_MS = 150_000;

// The heavy-command queue's lane for compiler runs (@intentic/lsp queue.ts names the same), entered at turn end with a
// short wait and the memory gate first; a run that cannot start in time is skipped, never forced into a full machine.
const turnEndQueue = (): RunLimits["queue"] =>
    queueRunEnabled()
        ? {
              command: QUEUE_RUN_BIN,
              args: ["--pool", "lsp-diag", "--limit", "2", "--wait", "90", "--memory-gate", "60", "--max-hold", "150", "--on-deadline", "skip", "--label", "lsp-diag", "--"],
              say: () => {},
          }
        : undefined;

// Asks a checker about one or more files. undefined means no project to check; `unavailable` means the checker itself
// refused rather than report from a half-loaded program.
export type DiagAnswer =
    | {
          readonly kind: "checked";
          readonly lines: readonly string[];
          // What the model needs to read the lines correctly, when only half a checker ran; TypeScript never sets this.
          readonly note?: string;
      }
    | { readonly kind: "unavailable" };

// Where a check is asked from: `placement` enters the checker into the view the paths are named for (undefined if that's
// this process's own); `named` maps a reported file back to the agent's name for it; `owner` is the conversation whose
// work it checks, stamped by name on every process the check starts (ownerStamp), so its memory and CPU are that
// conversation's on /agents.
interface CheckSite {
    readonly placement: CheckPlacement | undefined;
    readonly named: (file: string) => string;
    readonly owner: string | undefined;
}

// One file's check (python, per edit).
export interface DiagRequest extends CheckSite {
    readonly file: string;
}

export type DiagRunner = (request: DiagRequest) => Promise<DiagAnswer | undefined>;

// The turn's TypeScript files, checked together: one compiler run per project they fall in.
export interface TypeCheckRequest extends CheckSite {
    readonly files: readonly string[];
}

export type TypeCheckRunner = (request: TypeCheckRequest) => Promise<DiagAnswer | undefined>;

const runNativeTypeCheck: TypeCheckRunner = async ({ files, placement, named, owner }) => {
    const report = await diagnose({
        files,
        ...opt("placement", placement),
        ...opt("env", owner === undefined ? undefined : ownerStamp(owner)),
        limits: { timeoutMs: TURN_END_TIMEOUT_MS, queue: turnEndQueue() },
    });
    if (report === undefined) {
        return undefined;
    }
    if (report.unavailable.length > 0 && report.diagnostics.length === 0) {
        return { kind: "unavailable" };
    }
    return {
        kind: "checked",
        lines: report.diagnostics.map((d) => `${named(d.file)}:${d.line}:${d.column}: ${d.category} TS${d.code}: ${d.message}`),
    };
};

// Keeps only error lines the model must act on; warnings are dropped, and a file with none yields undefined. Severity
// is matched, not the code that follows it, since python's codes aren't TS's.
const errorLines = (lines: readonly string[]): string | undefined => {
    const errors = lines.filter((line) => line.includes(": error ")).slice(0, MAX_LINES);
    return errors.length === 0 ? undefined : errors.join("\n").slice(0, MAX_CHARS);
};

// What's wrong with a file's installed tree, if anything; injectable so tests need no fixture tree.
export type ModulesProbe = (file: string) => Promise<NearbyModules>;

// How many missing names are shown; enough to recognise the dependency just added.
const NAMED_MISSING = 3;

// Said alongside the diagnostics, not instead of them: a tree missing one package still checks everything else
// correctly. Tells the model the fix is an install, not an edit: the daemon may already be repairing the main tree,
// and a turn may run the package's install itself.
const staleNote = (missing: readonly string[]): string =>
    `Note: this package declares ${missing.length} ${missing.length === 1 ? "dependency" : "dependencies"} that ` +
    `${missing.length === 1 ? "is" : "are"} not installed (${missing.slice(0, NAMED_MISSING).join(", ")}${
        missing.length > NAMED_MISSING ? `, and ${missing.length - NAMED_MISSING} more` : ""
    }). Unresolved-import errors naming ${missing.length === 1 ? "it" : "those"} are the install being behind, not ` +
    "a mistake in this code. `mcp__deps__status` reports whether the daemon " +
    "is already repairing it.";

// A second reader of an edit: what a `file.edited` rule's command says about the file. `how` names what changed it;
// undefined means nothing to say.
export type EditReviewer = (file: string, how: string) => Promise<string | undefined>;

// Where the checks stand, settled once per turn and handed to every checker: asked in whose names, entered into whose
// namespace, reported back in whose names, so no checker mixes its own reading of anchor with the turn's.
// An isolated turn names its files inside its own mount namespace, which from the daemon is the main checkout, the same
// path but a different file. Anchored, the checker enters the turn's namespace and resolves the agent's own paths;
// uncheckpointed, the worktree stands on its own and only the reported names need mapping back.
const checkBoundary = (
    placement: TurnPlacement | undefined,
): {
    readonly checkPlacement: CheckPlacement | undefined;
    readonly asAgentNames: (file: string) => string;
    readonly inTurn: (file: string) => string;
} => {
    const plan = placement?.plan;
    const anchor = placement?.anchor;
    if (anchor === undefined) {
        return {
            checkPlacement: undefined,
            asAgentNames: (file) => fromWorktree(file, plan),
            inTurn: (file) => inWorktree(file, plan),
        };
    }
    // Anchored: the turn is asked in its own names and answers in them, so nothing is translated either way.
    return {
        checkPlacement: { enter: (command, args) => nsenterArgv(namespaceTargetOf(anchor), anchor.cwd, command, args) },
        asAgentNames: (file) => file,
        inTurn: (file) => file,
    };
};

// `lsp diag` is this sandbox's own type check; it exits 0 with an answer either way, so it proves types only when that
// answer names no error.
const LSP_DIAG = /(^|[\s;&|(])lsp\s+diag\b/u;

// What a Bash call is read for here: its command, and what it printed (a string, or the CLI's stdout/stderr record).
const BashInputSchema = z.object({ command: z.string().min(1) });
const BashResponseSchema = z.union([z.string(), z.object({ stdout: z.string().default(""), stderr: z.string().default("") }).transform((out) => `${out.stdout}\n${out.stderr}`)]);

// Whether a settled Bash call was a typecheck that passed: the agent has its own answer about types from here on.
const typesProven = (input: HookInput): boolean => {
    if (input.hook_event_name !== "PostToolUse") {
        return false;
    }
    const command = BashInputSchema.safeParse(input.tool_input).data?.command;
    const text = BashResponseSchema.safeParse(input.tool_response).data;
    if (command === undefined || text === undefined) {
        return false;
    }
    if (LSP_DIAG.test(command)) {
        return (
            checkOutcome({ status: "completed", text, command }) === "passed" &&
            !/: error TS\d+/u.test(text) &&
            !text.includes("diagnostics unavailable")
        );
    }
    return provesKind(command, "typecheck") && checkOutcome({ status: "completed", text, command }) === "passed";
};

/** The per-edit hooks, and the turn-end TypeScript check said from the Stop hook (turn-checks.ts `atTurnEnd`). */
export interface EditDiagnostics {
    readonly hooks: Partial<Record<HookEvent, HookCallbackMatcher[]>>;
    // What the turn's TypeScript changes still owe, in words the model reads, or undefined for nothing to say.
    readonly turnEnd: () => Promise<string | undefined>;
}

export const editDiagnostics = (
    placement?: TurnPlacement,
    typeCheck: TypeCheckRunner = runNativeTypeCheck,
    modules: ModulesProbe = modulesNear,
    shell?: ShellEditTracker,
    reviewers: readonly EditReviewer[] = [],
    pythonDiag: DiagRunner = runPythonDiag,
    // The conversation whose turn this is: every check these hooks start is stamped as its work (CheckSite.owner).
    owner?: string,
): EditDiagnostics => {
    const { checkPlacement, asAgentNames, inTurn } = checkBoundary(placement);
    // A standing note is keyed by its own text, so each distinct sentence is said once and two different ones do not
    // silence each other.
    const explained = new Set<string>();
    // Last report per file: suppressed per file, not globally, since two files failing the same way are two facts.
    const lastReport = new Map<string, string>();
    const oncePerTurn = (note: string): string | undefined => {
        if (explained.has(note)) {
            return undefined;
        }
        explained.add(note);
        return note;
    };
    // TypeScript files edited since the agent last proved types itself, in its own names. Files a command wrote are read
    // off the tracker at turn end instead (one scan, not one per command), from the same moment.
    const unchecked = new Set<string>();
    const sinceProof = (): void => {
        unchecked.clear();
        shell?.before();
    };
    sinceProof();
    // Structurally a check with no installed-tree probe (python-diagnostics.ts gates itself), and a note may qualify the
    // findings, said once, even alongside a clean result.
    const reviewPython = async (file: string, how: string): Promise<string | undefined> => {
        const output = await pythonDiag({ file: inTurn(file), placement: checkPlacement, named: asAgentNames, owner });
        if (output === undefined || output.kind === "unavailable") {
            return oncePerTurn(PYTHON_UNAVAILABLE_NOTE);
        }
        const qualifier = output.note === undefined ? undefined : oncePerTurn(output.note);
        const errors = errorLines(output.lines);
        if (errors === undefined) {
            lastReport.delete(file);
            return qualifier;
        }
        const repeat = lastReport.get(file) === errors;
        lastReport.set(file, errors);
        if (repeat && qualifier === undefined) {
            return undefined;
        }
        return `Python diagnostics for ${file} after ${how}:\n${errors}\n${qualifier === undefined ? "" : `${qualifier}\n`}`;
    };
    // Everything to say about one file after one edit call: python's check when it is python, then every reviewer, each
    // gating itself, all at once. A TypeScript file is only remembered for the turn's end.
    const afterEdit = async (file: string): Promise<string | undefined> => {
        const extension = extname(file);
        if (CHECKED_EXTENSIONS.has(extension)) {
            unchecked.add(file);
        }
        const notes = await Promise.all([
            PYTHON_EXTENSIONS.has(extension) ? reviewPython(file, "this edit") : Promise.resolve(undefined),
            ...reviewers.map((reviewer) =>
                reviewer(file, "this edit").catch(
                    // allow(silent-catch): a reviewer that throws has nothing to say about this edit, as it always did
                    () => undefined,
                ),
            ),
        ]);
        const spoken = notes.filter((note) => note !== undefined);
        return spoken.length === 0 ? undefined : spoken.join("\n\n");
    };
    const turnEnd = async (): Promise<string | undefined> => {
        const written = shell === undefined ? [] : (await shell.changed()).map((edit) => edit.path);
        const files = [...new Set([...unchecked, ...written])].filter((file) => CHECKED_EXTENSIONS.has(extname(file)) && !GENERATED.test(file)).slice(0, TURN_FILES);
        sinceProof();
        if (files.length === 0) {
            return undefined;
        }
        const targets = files.map(inTurn);
        // Anchored, this reads the MAIN checkout's installed tree, which is what the namespace binds in over the
        // worktree's empty directories, so it is what the agent resolves against. A tree that is absent checks nothing:
        // every import would read as broken whatever the turn did.
        const trees = await Promise.all(targets.map(async (target) => ({ target, nearby: await modules(target) })));
        const installed = trees.filter(({ nearby }) => nearby.kind !== "absent");
        if (installed.length === 0) {
            return undefined;
        }
        const output = await typeCheck({ files: installed.map(({ target }) => target), placement: checkPlacement, named: asAgentNames, owner });
        // A checker that could not run (short of memory past the queue's wait, a project that will not load) is no
        // finding about the change, and the turn is not kept going to hear that.
        const errors = output?.kind === "checked" ? errorLines(output.lines) : undefined;
        if (errors === undefined) {
            return undefined;
        }
        const missing = [...new Set(installed.flatMap(({ nearby }) => (nearby.kind === "absent" ? [] : nearby.missing)))];
        return (
            `TypeScript diagnostics for this turn's changes (${files.length} file${files.length === 1 ? "" : "s"} checked as the turn ended):\n${errors}${missing.length === 0 ? "" : `\n${staleNote(missing)}`}`
        );
    };
    const said = (context: string | undefined): HookJSONOutput =>
        context === undefined ? {} : { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context } };
    return {
        turnEnd,
        hooks: {
            PostToolUse: [
                {
                    matcher: EDIT_TOOLS,
                    hooks: [
                        namedHook("edit-reviewers", async (input) => {
                            if (input.hook_event_name !== "PostToolUse") {
                                return {};
                            }
                            const file = editedPath(input.tool_input);
                            return file === undefined ? {} : said(await afterEdit(file));
                        }),
                    ],
                },
                {
                    // Nothing is checked per command: this only notes a typecheck the agent ran itself, which settles
                    // what the turn's end would otherwise check.
                    matcher: "Bash",
                    hooks: [
                        namedHook("types-proven", async (input: HookInput): Promise<HookJSONOutput> => {
                            if (typesProven(input)) {
                                sinceProof();
                            }
                            return {};
                        }),
                    ],
                },
            ],
        },
    };
};
