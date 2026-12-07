import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { estimateTokens } from "@intentic/base/format";
import {
    chainContext,
    contentChars,
    copySession,
    type CopyPlan,
    mainBlocks,
    overheadOf,
    parseSession,
    readSessionChain,
    type SessionLine,
} from "./claude-session-copy.js";
import { callsAndResults, type Result, targetOf } from "./claude-session-trim.js";

/* THE TOOL RESULTS A MODEL ASKED TO CLEAR FROM ITS OWN CONTEXT (agent/run/harness/prune/context-prune.ts is the tool).

   The model names results by what it can see: the tool, the command or file a call was about, a size, how recent. A
   result matching any one of its selectors is cleared, every field of a selector having to match; `{}` matches every
   result. The prune's own call, and anything after it, is never cleared. Nothing else is decided here: guidance, a file
   still being edited, the newest results all go if a selector names them, since the model asked (the cold trim is the
   daemon's own rule, claude-session-trim.ts). A cleared result becomes a stub saying the model cleared it and where its
   full output is on disk, when it is; its call's long arguments are cut as a trimmed copy cuts them. The copy is written
   beside the session under a new id by the same machinery the limit hand-off resumes (claude-session-copy.ts), with
   thinking left in place, so the original stays whole for the history and for falling back to. */

export const PRUNE_TOOL = "mcp__context__prune";

// What a screenshot or other image result counts as against `min_tokens`, since its text is a placeholder.
const IMAGE_TOKENS = 1_600;

export const PruneSelectorSchema = z
    .object({
        tool: z
            .string()
            .min(1)
            .optional()
            .describe("The tool's name as you called it (Bash, Read, Grep, mcp__web__browser_snapshot); ending in * matches every tool whose name starts so."),
        command: z.string().min(1).optional().describe("Text the Bash command contains."),
        file: z.string().min(1).optional().describe("Text the file or folder path a call named contains (Read, Edit, Write, Grep, Glob and the like)."),
        min_tokens: z.number().int().positive().optional().describe("Only results at least this long, in tokens (about four characters each)."),
        before_last: z
            .number()
            .int()
            .nonnegative()
            .optional()
            .describe("Only results older than your newest N tool results: 0 is every result so far, 10 keeps the newest ten out of it."),
    })
    .strict();

// The tool's input fields as the MCP server takes them (agent/run/harness/prune/context-prune.ts).
export const PRUNE_ASK_FIELDS = {
    clear: z
        .array(PruneSelectorSchema)
        .min(1)
        .describe("Which tool results to clear. A result is cleared when it matches any one entry, and matches an entry when it fits every field given; {} matches every result."),
    note: z
        .string()
        .optional()
        .describe("Your own text, kept in the conversation at this call in place of what is cleared: what you still need from it."),
};
export const PruneAskSchema = z.object(PRUNE_ASK_FIELDS);
export type PruneAsk = z.infer<typeof PruneAskSchema>;
export type PruneSelector = z.infer<typeof PruneSelectorSchema>;

// What a prune clears, and the context before and after it, estimated off the session's own measured context.
export interface PruneMeasure {
    readonly cleared: number;
    readonly tokensBefore: number | undefined;
    readonly tokensAfter: number | undefined;
}

const resultTokens = (result: Result): number => (result.image ? IMAGE_TOKENS : estimateTokens(result.text));

const toolMatches = (pattern: string, name: string | undefined): boolean =>
    name !== undefined && (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern);

const pathsOf = (result: Result): string[] =>
    [result.call?.input.file_path, result.call?.input.path].filter((path): path is string => path !== undefined && path !== "");

const matches = (selector: PruneSelector, result: Result, recency: number): boolean =>
    (selector.tool === undefined || toolMatches(selector.tool, result.call?.name)) &&
    (selector.command === undefined || (result.call?.name === "Bash" && (result.call.input.command ?? "").includes(selector.command))) &&
    (selector.file === undefined || pathsOf(result).some((path) => path.includes(selector.file!))) &&
    (selector.min_tokens === undefined || resultTokens(result) >= selector.min_tokens) &&
    (selector.before_last === undefined || recency >= selector.before_last);

/* ---------- the stub ---------- */

// Where a result's full output still is, by the pointer its own text carries: the CLI's saved copy of a long result,
// the output cap's retained capture (output-cleaners output-cap.mjs), a background job's log.
const ON_DISK = [/Full output saved to: (\S+)/u, /retrieve-output (\S+)/u, /Full output so far: (\S+)/u];

const savedAt = (text: string): string | undefined => {
    for (const pattern of ON_DISK) {
        const path = pattern.exec(text)?.[1];
        if (path !== undefined) {
            return path.replace(/[.,;)\]]+$/u, "");
        }
    }
    return undefined;
};

const whereItIs = (result: Result): string => {
    const saved = savedAt(result.text);
    if (saved !== undefined) {
        return `Full output: ${saved}`;
    }
    const read = result.call?.name === "Read" ? result.call.input.file_path : undefined;
    return read === undefined ? "Not kept on disk." : `The file is on disk: read ${read} again for it.`;
};

export const pruneStub = (result: Result): string => {
    const lines = result.text === "" ? 0 : result.text.split("\n").length;
    const target = result.call === undefined ? "" : targetOf(result.call);
    const what = result.call === undefined ? "a tool result" : `${result.call.name}${target === "" ? "" : ` ${target}`}`;
    return `[Cleared by you with context prune: ${what}, was ${lines} line${lines === 1 ? "" : "s"}. ${whereItIs(result)}]`;
};

/* ---------- the plan ---------- */

const PruneCallSchema = z.object({ type: z.literal("tool_use"), id: z.string(), name: z.literal(PRUNE_TOOL) });

// Where the prune's own call sits among the blocks: the one named, else the newest prune call there; past the end when
// it is not in the chain yet (the call is still being answered as it is measured).
const pruneCallAt = (blocks: Parameters<typeof callsAndResults>[0], callId: string | undefined): number => {
    const calls = blocks.flatMap((block, at) => {
        const call = PruneCallSchema.safeParse(block);
        return call.success ? [{ at, id: call.data.id }] : [];
    });
    const own = callId === undefined ? calls.at(-1) : calls.find((call) => call.id === callId);
    return own?.at ?? Number.POSITIVE_INFINITY;
};

export type PrunePlan = CopyPlan;

// `blocks` are the main chain's message blocks in order; `callId` the prune's own call, when it is in the chain yet.
export const prunePlan = (blocks: Parameters<typeof callsAndResults>[0], ask: PruneAsk, callId?: string): PrunePlan => {
    const { results } = callsAndResults(blocks);
    const stop = pruneCallAt(blocks, callId);
    const before = results.filter((result) => result.at < stop && result.call?.name !== PRUNE_TOOL);
    const cleared = new Map<string, { readonly stub: string }>();
    for (const [index, result] of before.entries()) {
        const recency = before.length - 1 - index;
        if (!ask.clear.some((selector) => matches(selector, result, recency))) {
            continue;
        }
        const stub = pruneStub(result);
        // A stub no shorter than what it names saves nothing and says less: that result stays as it was.
        if (result.image || stub.length < result.text.length) {
            cleared.set(result.id, { stub });
        }
    }
    return { kept: new Set(results.map((result) => result.id).filter((id) => !cleared.has(id))), cleared };
};

/* ---------- measured on the session ---------- */

// The copy's context, scaled from the session's own measured context by the share of its characters the copy keeps;
// the part that is not the conversation (system prompt, tools) is not scaled.
const scaled = (chain: readonly SessionLine[], copied: string): Pick<PruneMeasure, "tokensBefore" | "tokensAfter"> => {
    const before = chainContext(chain);
    if (before === undefined) {
        return { tokensBefore: undefined, tokensAfter: undefined };
    }
    const full = contentChars(chain);
    const overhead = Math.min(before, overheadOf(chain));
    const after = full === 0 ? before : Math.round(overhead + ((before - overhead) * contentChars(parseSession(copied))) / full);
    return { tokensBefore: before, tokensAfter: after };
};

// What a prune would clear in the session as it stands, without writing anything; undefined when it cannot be read.
export const measurePrune = async (store: string, sessionId: string, ask: PruneAsk): Promise<PruneMeasure | undefined> => {
    const read = await readSessionChain(store, sessionId, false);
    if (read === undefined) {
        return undefined;
    }
    const plan = prunePlan(mainBlocks(read.chain), ask);
    const { text } = copySession(read.chain, Number.POSITIVE_INFINITY, "measure", plan, { keepThinking: true });
    return { cleared: plan.cleared.size, ...scaled(read.chain, text) };
};

export interface PrunedCopy extends PruneMeasure {
    readonly sessionId: string;
}

// Writes the pruned copy beside the session and answers its id. `answer` is what the prune call's own result says in the
// copy, given what was measured. Undefined when the session cannot be read or nothing would be cleared.
export const writePrunedCopy = async (
    store: string,
    sessionId: string,
    ask: PruneAsk,
    callId: string | undefined,
    answer: (measure: PruneMeasure) => string,
): Promise<PrunedCopy | undefined> => {
    const read = await readSessionChain(store, sessionId, false);
    if (read === undefined) {
        return undefined;
    }
    const plan = prunePlan(mainBlocks(read.chain), ask, callId);
    if (plan.cleared.size === 0) {
        return undefined;
    }
    const copyId = randomUUID();
    const measured = { cleared: plan.cleared.size, ...scaled(read.chain, copySession(read.chain, Number.POSITIVE_INFINITY, copyId, plan, { keepThinking: true }).text) };
    const cleared = new Map(plan.cleared);
    if (callId !== undefined) {
        cleared.set(callId, { stub: answer(measured) });
    }
    const { text } = copySession(read.chain, Number.POSITIVE_INFINITY, copyId, { kept: plan.kept, cleared }, { keepThinking: true });
    await writeFile(join(dirname(read.path), `${copyId}.jsonl`), text, { flag: "wx" });
    return { sessionId: copyId, ...measured };
};
