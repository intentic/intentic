import { basename, normalize } from "node:path";
import { z } from "zod";
import type { SessionBlock } from "./claude-session-copy.js";

/* WHICH TOOL RESULTS A TRIMMED SESSION KEEPS WHOLE (claude-session-copy.ts copySession writes the copy).

   A result is cleared for one of two reasons. It is SUPERSEDED when a later result shows everything it did: later Reads
   of the file returned every line it returned, a later Write replaced the file, or the same command ran again and
   succeeded. Dropping it loses nothing, so it goes even from among the newest. Or it has AGED: it is not among the
   newest `keep` results, no recent call names its file, and it is not guidance. A result no longer than its stub would
   be is left as it was either way.

   Guidance is never aged out: a Skill's result, and an instruction file (AGENTS.md, CLAUDE.md, SKILL.md, a skill's
   folder, the sandbox's config docs) read or printed by a shell. A reference runtime dropped a STYLE.md the agent had
   been told to follow, and the agent stopped following it in 8 runs of 8 (refs/sagent,
   prompt_debug/cases/prune_keeps_rules.md).

   Measured over the sandbox's own sessions with bench/trim-bench.ts (2026-12-03, 105 cold-trim cuts of the 300 newest):
   the copy keeps 39.1% of the context's tokens, against 39.2% under the rule before (any later Read, Edit or Write of
   the path cleared a Read; only the newest ten others stayed). That rule stubbed 160 guidance results and 201 results
   of files still being named that this one keeps, and 3,703 outputs no longer than the stubs it put in their place. */

// Why a result was cleared, which its stub says, since each has a different way back.
export type Clearing = "reread" | "rewritten" | "rerun" | "aged";

export interface TrimPlan {
    // The results kept whole, by tool_use id.
    readonly kept: ReadonlySet<string>;
    // The results cleared, with why each went and the line that takes its place. A result in neither is left as it was,
    // being no longer than its stub would be.
    readonly cleared: ReadonlyMap<string, { readonly why: Clearing; readonly stub: string }>;
    // Results kept only because they are guidance, or because a recent call names their file.
    readonly guidance: ReadonlySet<string>;
    readonly referenced: ReadonlySet<string>;
}

export interface TrimOptions {
    // How many of the newest tool calls count as naming a file the work is still on.
    readonly referenceWindow?: number;
    // Whether a later Edit of a file supersedes an earlier Read of it (see EDIT_SUPERSEDES).
    readonly editSupersedes?: boolean;
}

// A file result stays when one of the newest 20 tool calls names its file. What that costs is mostly the input of the
// Edits and Writes to it, which stays uncapped: over the bench's cuts a window of 20 keeps 39.1% of the context, none
// 37.3%, 40 calls 39.5%, 80 calls 40.8%, and no bound 41.4%.
export const TRIM_REFERENCE_WINDOW = 20;

// A later Edit does NOT supersede an earlier Read. Every line outside the edited span is still what the Read showed,
// and the Edit's own call carries the old and new text of the span it changed, so Read + Edit is the file as it now
// stands; clearing the Read on an Edit makes the agent read the whole file again to touch its next line. The rule
// before did clear it, and over the bench's cuts that cleared 9 more results of 12,344, 0.1% of the characters.
const EDIT_SUPERSEDES = false;

// What the CLI's Read returns at most when no limit is given; a read that hit it may not be the whole file.
const READ_LINE_CAP = 2000;

/* ---------- the calls and results of a chain ---------- */

const optionalText = z.string().optional().catch(undefined);
const optionalNumber = z.number().optional().catch(undefined);

// The arguments this module reads off a call; any other key is dropped.
const CallInputSchema = z
    .object({
        file_path: optionalText,
        path: optionalText,
        command: optionalText,
        pattern: optionalText,
        query: optionalText,
        url: optionalText,
        description: optionalText,
        subject: optionalText,
        prompt: optionalText,
        offset: optionalNumber,
        limit: optionalNumber,
        run_in_background: z.boolean().optional().catch(undefined),
    })
    .catch({});
type CallInput = z.infer<typeof CallInputSchema>;

const ToolUseSchema = z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string(), input: z.unknown() });

const ResultPartSchema = z.object({ type: z.string(), text: z.string().optional().catch(undefined) });
const ToolResultSchema = z.object({
    type: z.literal("tool_result"),
    tool_use_id: z.string(),
    is_error: z.boolean().optional().catch(undefined),
    content: z
        .union([z.string().transform((text) => [{ type: "text", text }]), z.array(ResultPartSchema)])
        .optional()
        .catch(undefined),
});

export interface ToolCall {
    readonly name: string;
    readonly input: CallInput;
    // Every string the call was given, for naming a file anywhere in it.
    readonly said: string;
}

export interface Result {
    readonly id: string;
    readonly at: number;
    readonly call: ToolCall | undefined;
    readonly ok: boolean;
    readonly text: string;
    readonly image: boolean;
}

export interface Called {
    readonly at: number;
    readonly call: ToolCall;
}

const callOf = (block: z.infer<typeof ToolUseSchema>): ToolCall => ({
    name: block.name,
    input: CallInputSchema.parse(block.input),
    // A string's own line breaks stay apart from the path beside them.
    said: (JSON.stringify(block.input) ?? "").replaceAll(/\\[nrt]/gu, " "),
});

const resultOf = (block: z.infer<typeof ToolResultSchema>, at: number, call: ToolCall | undefined): Result => {
    const parts = block.content ?? [];
    return {
        id: block.tool_use_id,
        at,
        call,
        ok: block.is_error !== true,
        text: parts.map((part) => (part.type === "text" ? (part.text ?? "") : `[${part.type}]`)).join("\n"),
        image: parts.some((part) => part.type !== "text"),
    };
};

export const callsAndResults = (blocks: readonly SessionBlock[]) => {
    const byId = new Map<string, ToolCall>();
    const calls: Called[] = [];
    const results: Result[] = [];
    for (const [at, block] of blocks.entries()) {
        const use = ToolUseSchema.safeParse(block);
        if (use.success) {
            const call = callOf(use.data);
            byId.set(use.data.id, call);
            calls.push({ at, call });
            continue;
        }
        const result = ToolResultSchema.safeParse(block);
        if (result.success) {
            results.push(resultOf(result.data, at, byId.get(result.data.tool_use_id)));
        }
    }
    return { calls, results };
};

const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit"]);

const pathOf = (call: ToolCall | undefined): string | undefined => {
    const path = call !== undefined && FILE_TOOLS.has(call.name) ? (call.input.file_path ?? call.input.path) : undefined;
    return path === undefined || path === "" ? undefined : normalize(path);
};

// The command as the model wrote it: the session records the call's own input, not the tmux-run line the PreToolUse
// hook rewrites it to (agent-terminals.ts). A background run's result is a job id, not output, so it is never compared.
const foregroundCommand = (call: ToolCall | undefined): string | undefined => {
    const command = call?.name === "Bash" && call.input.run_in_background !== true ? call.input.command?.trim() : undefined;
    return command === "" ? undefined : command;
};

/* ---------- the stub ---------- */

const TARGET_KEYS = ["file_path", "path", "command", "pattern", "query", "url", "description", "subject", "prompt"] as const;

// The one argument that says what a call was about: the path, the command, the pattern.
export const targetOf = (call: ToolCall): string => {
    const value = TARGET_KEYS.map((key) => call.input[key]).find((each) => each !== undefined && each !== "");
    const flat = (value ?? "").replaceAll(/\s+/gu, " ");
    return flat.length > 120 ? `${flat.slice(0, 120)}…` : flat;
};

const recovery = (call: ToolCall | undefined, why: Clearing): string => {
    const path = pathOf(call);
    const command = foregroundCommand(call) ?? (call?.name === "Bash" ? call.input.command : undefined);
    if (why === "reread") {
        return `Later reads of ${path ?? "the file"} show these lines again.`;
    }
    if (why === "rewritten") {
        return `${path ?? "The file"} was written again later; re-read it if you need it.`;
    }
    if (why === "rerun") {
        return "A later run of the same command shows its newer output.";
    }
    if (call?.name === "Read" && path !== undefined) {
        return `Re-read ${path} if you need it.`;
    }
    return command === undefined ? "Run it again if you need it." : `Re-run ${command} if you need it.`;
};

const stubFor = (call: ToolCall | undefined, text: string, why: Clearing): string => {
    const lines = text === "" ? 0 : text.split("\n").length;
    const target = call === undefined ? "" : targetOf(call);
    const what = call === undefined ? "tool" : `${call.name}${target === "" ? "" : ` ${target}`}`;
    return `[Output cleared at hand-off to save context: ${what}, was ${lines} line${lines === 1 ? "" : "s"}. ${recovery(call, why)}]`;
};

/* ---------- superseded: shown again later ---------- */

// Lines [first, end), 1-based as the CLI numbers them.
type Span = readonly [number, number];

interface Shown {
    readonly whole: boolean;
    readonly span: Span | undefined;
}

// A line of the CLI's Read output: its number, then a tab (an arrow in older CLIs), then the file's line.
const NUMBERED = /^\s*(\d+)(?:\t|→)/u;
// A Read that showed no lines of the file: the CLI's "unchanged since your last read" reply, which points back at the
// earlier result, and its warnings (empty file, offset past the end).
const NOTHING_SHOWN = /unchanged since|^\s*<system-reminder>/iu;

// The lines a Read showed: the numbers its output carries, else the span it asked for.
const shownBy = ({ input }: ToolCall, text: string, image: boolean): Shown => {
    const asked = input.offset === undefined && input.limit === undefined;
    const numbers = text.split("\n").flatMap((line) => NUMBERED.exec(line)?.slice(1, 2).map(Number) ?? []);
    if (image || (numbers.length === 0 && asked && !NOTHING_SHOWN.test(text))) {
        return { whole: true, span: undefined };
    }
    if (numbers.length > 0) {
        const first = Math.min(...numbers);
        return { whole: asked && first === 1 && numbers.length < READ_LINE_CAP, span: [first, Math.max(...numbers) + 1] };
    }
    if (NOTHING_SHOWN.test(text)) {
        return { whole: false, span: undefined };
    }
    const first = Math.max(1, input.offset ?? 1);
    return { whole: false, span: [first, first + (input.limit ?? READ_LINE_CAP)] };
};

const covered = (span: Span, later: readonly Span[]): boolean => {
    let reached = span[0];
    for (const [first, end] of later.toSorted((a, b) => a[0] - b[0])) {
        if (first > reached) {
            break;
        }
        reached = Math.max(reached, end);
    }
    return reached >= span[1];
};

// What the results after the one being judged showed of a file.
interface Later {
    whole: boolean;
    rewritten: boolean;
    readonly spans: Span[];
}

// Judges one file result against what came after it, then adds what it showed.
const judgeFile = (result: Result & { readonly call: ToolCall }, later: Later, editSupersedes: boolean): Clearing | undefined => {
    if (result.call.name !== "Read") {
        later.rewritten ||= result.call.name === "Write" || editSupersedes;
        return undefined;
    }
    const shown = shownBy(result.call, result.text, result.image);
    const reread = later.whole ? shown.whole || shown.span !== undefined : shown.span !== undefined && covered(shown.span, later.spans);
    later.whole ||= shown.whole;
    if (shown.span !== undefined) {
        later.spans.push(shown.span);
    }
    if (later.rewritten) {
        return "rewritten";
    }
    return reread ? "reread" : undefined;
};

const supersededBy = (results: readonly Result[], editSupersedes: boolean): Map<string, Clearing> => {
    const files = new Map<string, Later>();
    const ran = new Set<string>();
    const gone = new Map<string, Clearing>();
    for (const result of results.toReversed()) {
        const { call } = result;
        const command = foregroundCommand(call);
        const path = result.ok ? pathOf(call) : undefined;
        // A run that failed is superseded by a later one that succeeded, but supersedes nothing itself.
        if (command !== undefined && ran.has(command)) {
            gone.set(result.id, "rerun");
        }
        if (command !== undefined && result.ok) {
            ran.add(command);
        }
        if (path === undefined || call === undefined) {
            continue;
        }
        const later = files.get(path) ?? { whole: false, rewritten: false, spans: [] };
        files.set(path, later);
        const why = judgeFile({ ...result, call }, later, editSupersedes);
        if (why !== undefined) {
            gone.set(result.id, why);
        }
    }
    return gone;
};

/* ---------- guidance: never aged out ---------- */

const INSTRUCTION_NAMES = new Set(["AGENTS.md", "AGENTS.local.md", "CLAUDE.md", "CLAUDE.local.md", "SKILL.md"]);
const GUIDANCE_DIRS = /(?:^|\/)(?:\.claude\/skills\/|\.intentic\/config\/.*\.md$)/u;

export const isInstructionFile = (path: string): boolean => INSTRUCTION_NAMES.has(basename(path)) || GUIDANCE_DIRS.test(path);

// A shell command that prints an instruction file: a pager or slicer with the file among its arguments.
const PRINTS = /(?:^|[\s;&|(])(?:cat|head|tail|sed|nl|less|bat)\s/u;
const printsInstructions = (command: string): boolean =>
    PRINTS.test(command) && command.split(/[\s;&|()<>]+/u).some((word) => word !== "" && isInstructionFile(word.replaceAll(/^["']|["']$/gu, "")));

const isGuidance = (call: ToolCall | undefined): boolean => {
    if (call?.name === "Skill") {
        return true;
    }
    const path = call?.name === "Read" ? pathOf(call) : undefined;
    const command = foregroundCommand(call);
    return path === undefined ? command !== undefined && printsInstructions(command) : isInstructionFile(path);
};

/* ---------- referenced: a file the work is still on ---------- */

const escaped = (text: string): string => text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

// The path whole or by its last two parts, standing as a word of its own: `a.ts` is not named by `data.ts`, nor
// `/file1` by `/file10`.
const nameOf = (path: string): RegExp => {
    const short = path
        .split("/")
        .filter((part) => part !== "")
        .slice(-2)
        .join("/");
    const names = [...new Set([path, short])].filter((name) => name !== "").map(escaped);
    return new RegExp(String.raw`(?<![\w.-])(?:${names.join("|")})(?![\w/-]|\.\w)`, "u");
};

const referencedBy = (results: readonly Result[], calls: readonly Called[], candidates: ReadonlySet<string>, window: number): Set<string> => {
    const recent = calls.slice(Math.max(0, calls.length - window));
    const referenced = new Set<string>();
    for (const result of results) {
        const path = candidates.has(result.id) ? pathOf(result.call) : undefined;
        const name = path === undefined ? undefined : nameOf(path);
        if (name !== undefined && recent.some(({ at, call }) => at > result.at && name.test(call.said))) {
            referenced.add(result.id);
        }
    }
    return referenced;
};

/* ---------- the plan ---------- */

// `blocks` are the main chain's message blocks in order. `keep: Infinity` keeps every result.
export const trimPlan = (blocks: readonly SessionBlock[], keep: number, options: TrimOptions = {}): TrimPlan => {
    const { calls, results } = callsAndResults(blocks);
    if (keep === Number.POSITIVE_INFINITY) {
        return { kept: new Set(results.map((result) => result.id)), cleared: new Map(), guidance: new Set(), referenced: new Set() };
    }
    const superseded = supersededBy(results, options.editSupersedes ?? EDIT_SUPERSEDES);
    const current = results.filter((result) => !superseded.has(result.id));
    const newest = new Set(current.slice(Math.max(0, current.length - keep)).map((result) => result.id));
    const older = current.filter((result) => !newest.has(result.id));
    const guidance = new Set(older.filter((result) => isGuidance(result.call)).map((result) => result.id));
    const files = new Set(older.filter((result) => result.ok && !guidance.has(result.id) && pathOf(result.call) !== undefined).map((result) => result.id));
    const referenced = referencedBy(results, calls, files, options.referenceWindow ?? TRIM_REFERENCE_WINDOW);
    const kept = new Set([...newest, ...guidance, ...referenced]);
    const cleared = new Map(
        results
            .filter((result) => !kept.has(result.id))
            .flatMap((result) => {
                const why = superseded.get(result.id) ?? "aged";
                const stub = stubFor(result.call, result.text, why);
                // A stub at least as long as the output it names saves nothing and says less: that result stays as it
                // was, though its call's input is capped like that of any other result not kept.
                return !result.image && stub.length >= result.text.length ? [] : [[result.id, { why, stub }] as const];
            }),
    );
    return { kept, cleared, guidance, referenced };
};
