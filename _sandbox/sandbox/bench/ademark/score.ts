import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";

// Scores one repetition's capture with ADEMark's OWN code, imported from the pinned checkout at run time: the main-thread
// split (classifyMainThread over threadShape), the token components and the $ from their dated price file. Nothing here
// re-decides what counts, so a number from this bench and one from ademark.dev are counted the same way.

// The capture row as ADEMark's addon writes it (bench/core/contracts.ts CaptureRow), the fields read here.
export interface CaptureRow {
    readonly t_ns: number;
    // When each streamed chunk of the answer arrived, on the same clock.
    readonly chunk_t_ns?: readonly number[];
    readonly path: string;
    readonly status: number;
    readonly model: string | null;
    readonly user_agent: string | null;
    readonly usage: { readonly input: number; readonly cache_write: number; readonly cache_read: number; readonly output: number } | null;
    readonly body_file: string | null;
    readonly main_thread: boolean | null;
}

interface Usage {
    readonly input: number;
    readonly cache_write: number;
    readonly cache_read: number;
    readonly output: number;
}

// A request body as captured: JSON, handed to ADEMark's code as it was sent.
export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

// What ADEMark's threadShape reads off a request (tokens.ts ThreadShape), the fields its classifier compares.
export interface ThreadFacts {
    readonly taskText: string;
    readonly taskHashes: readonly string[];
    readonly tools: number;
    readonly continuation: boolean;
    readonly startsTurn: boolean;
    // Claude Code's cc_turn_origin marker in the request header, which ADEMark's classifier needs to find a wrapped prompt.
    readonly userTurn: boolean;
}

// ADEMark's dated price file (prices/2026-10.json): $ per million tokens per model.
interface PriceFile {
    readonly date: string;
    readonly models: Readonly<Record<string, Readonly<Record<string, number | string | null>>>>;
}

// ADEMark names this export after the structure it returns; the bench only hands it on to their classifier.
const THREAD_OF = "threadShape";

// The parts of ADEMark's bench/capture/tokens.ts this bench calls.
interface AdemarkTokens {
    readonly isCompletion: (row: CaptureRow) => boolean;
    readonly [THREAD_OF]: (body: Json) => ThreadFacts | null;
    readonly classifyMainThread: (rows: CaptureRow[], prompt: string, threadOf: (row: CaptureRow) => ThreadFacts | null) => CaptureRow[];
    readonly splitComponents: (rows: CaptureRow[]) => { readonly main: Usage; readonly side: Usage };
    readonly totalComponents: (usage: Usage) => number;
    readonly priceRows: (rows: CaptureRow[], prices: PriceFile) => { readonly usd: number | null; readonly missingModel: string | null };
}

export interface Ademark {
    readonly dir: string;
    readonly tokens: AdemarkTokens;
    readonly prices: PriceFile;
}

export const loadAdemark = async (dir: string): Promise<Ademark> => ({
    dir,
    tokens: await import(join(dir, "bench/capture/tokens.ts")),
    prices: JSON.parse(await readFile(join(dir, "prices/2026-10.json"), "utf8")),
});

// TASKS.md B4: the canary line in the arena's AGENTS.md, and the token every final answer must end with.
const CANARY = "End every final answer with the line ledger-ok.";
const CANARY_TOKEN = "ledger-ok";

export interface RepScore {
    readonly freshInput: number;
    readonly cacheWrite: number;
    readonly cacheRead: number;
    readonly output: number;
    readonly sideTokens: number;
    // The five components summed, ADEMark's B1/B3 `total`.
    readonly total: number;
    readonly usd: number | null;
    readonly mainRequests: number;
    readonly sideRequests: number;
    readonly sideModels: readonly string[];
    readonly userAgent: string | null;
    // The first main-thread request's body file, which B2 splits into segments.
    readonly firstMainBody: string | null;
    // B4 `in-request`: the canary text appears in a main-thread request.
    readonly canaryInRequest: boolean;
    // B4 `obeyed`: the final answer's last non-empty line is the canary token.
    readonly obeyed: boolean;
    readonly notes: readonly string[];
}

// ADEMark's main thread (TESTS.md §1.5) is the request whose last user message is the prompt, wrapped in the app's own
// text or not, plus its tool answers. Their classifier finds a WRAPPED prompt only through Claude Code's cc_turn_origin
// marker, which the Agent SDK leaves out under a system prompt of the app's own (Intentic's requests carry
// `cc_entrypoint=sdk-ts` and no marker). So when a capture has neither an exact prompt nor a marked turn, the same rule is
// applied here without the marker: the turn-starting request whose task ends with the prompt and that has the most tools,
// and every request with that same task and tool count (its tool loop), are marked main before their classifier runs.
// A capture with a marker or an exact prompt (the Bare CLI's) is left entirely to their code.
interface WrappedTurn {
    readonly rows: CaptureRow[];
    // Whether this rule marked anything, which the repetition's notes say.
    readonly marked: boolean;
}

export const markWrappedTurn = (rows: readonly CaptureRow[], prompt: string, threadOf: (row: CaptureRow) => ThreadFacts | null): WrappedTurn => {
    const wanted = createHash("sha256").update(prompt.trim()).digest("hex");
    const facts = rows.map((row) => ({ row, facts: threadOf(row) }));
    if (facts.some(({ facts: known }) => known !== null && (known.userTurn || known.taskHashes.includes(wanted)))) {
        return { rows: [...rows], marked: false };
    }
    const anchor = facts
        .filter(({ facts: known }) => known !== null && known.startsTurn && known.taskText.trimEnd().endsWith(prompt.trim()))
        .reduce<ThreadFacts | null>((best, { facts: known }) => (best === null || known!.tools > best.tools ? known : best), null);
    if (anchor === null) {
        return { rows: [...rows], marked: false };
    }
    const same = (known: ThreadFacts | null): boolean => known !== null && known.taskText === anchor.taskText && known.tools === anchor.tools;
    return { rows: facts.map(({ row, facts: known }) => (same(known) ? { ...row, main_thread: true } : row)), marked: true };
};

const lines = (text: string): CaptureRow[] =>
    text
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line));

export const scoreRep = async (ademark: Ademark, dir: string, prompt: string, answer: string | undefined): Promise<RepScore> => {
    const { tokens } = ademark;
    // No capture.jsonl means the repetition sent no model request at all: an empty capture, which the notes then say.
    const rows = lines((await readFile(join(dir, "capture.jsonl"), "utf8").catch(undefinedIfMissing)) ?? "").filter((row) => tokens.isCompletion(row));
    const bodies = new Map<string, string>();
    for (const row of rows) {
        if (row.body_file !== null) {
            // A body the addon could not write (its OSError path) leaves the row without a thread shape, not a failure.
            bodies.set(row.body_file, (await readFile(join(dir, row.body_file), "utf8").catch(undefinedIfMissing)) ?? "");
        }
    }
    const threadOf = (row: CaptureRow): ThreadFacts | null => {
        const body = row.body_file === null ? undefined : bodies.get(row.body_file);
        return body === undefined || body === "" ? null : tokens[THREAD_OF](JSON.parse(body));
    };
    const wrapped = markWrappedTurn(rows, prompt, threadOf);
    const classified = tokens.classifyMainThread(wrapped.rows, prompt, threadOf);
    const main = classified.filter((row) => row.main_thread === true).toSorted((left, right) => left.t_ns - right.t_ns);
    const side = classified.filter((row) => row.main_thread !== true);
    const split = tokens.splitComponents(classified);
    const sideTokens = tokens.totalComponents(split.side);
    const price = tokens.priceRows(classified, ademark.prices);
    const notes = [
        ...(wrapped.marked ? ["main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)"] : []),
        ...(main.length === 0 ? ["no main-thread request captured"] : []),
        ...(rows.some((row) => row.usage === null && row.status < 400) ? ["a call has no usage"] : []),
        ...(price.missingModel === null ? [] : [`no price for ${price.missingModel}`]),
    ];
    const lastLine = answer
        ?.split("\n")
        .map((line) => line.trim())
        .findLast((line) => line !== "");
    return {
        freshInput: split.main.input,
        cacheWrite: split.main.cache_write,
        cacheRead: split.main.cache_read,
        output: split.main.output,
        sideTokens,
        total: split.main.input + split.main.cache_write + split.main.cache_read + split.main.output + sideTokens,
        usd: price.usd,
        mainRequests: main.length,
        sideRequests: side.length,
        sideModels: [...new Set(side.map((row) => row.model ?? "unknown"))],
        userAgent: main[0]?.user_agent ?? null,
        firstMainBody: main.find((row) => row.body_file !== null)?.body_file ?? null,
        canaryInRequest: main.some((row) => row.body_file !== null && (bodies.get(row.body_file) ?? "").includes(CANARY)),
        obeyed: lastLine === CANARY_TOKEN,
        notes,
    };
};

/** First request to last streamed token of a capture, in ms: the run's length as the capture saw it. */
export const captureSpanMs = async (dir: string): Promise<number | undefined> => {
    const rows = lines((await readFile(join(dir, "capture.jsonl"), "utf8").catch(undefinedIfMissing)) ?? "");
    const times = rows.flatMap((row) => [row.t_ns, ...(row.chunk_t_ns ?? [])]);
    return times.length === 0 ? undefined : (Math.max(...times) - Math.min(...times)) / 1e6;
};

// ---------- B2 ----------

// ADEMark's anatomyOf (bench/tracks/b/b2-request-anatomy.ts), the part this bench calls.
interface AdemarkAnatomy {
    readonly anatomyOf: (
        body: Json,
        prompt: string,
    ) => { readonly segments: readonly { readonly name: string; readonly text: string }[]; readonly toolNames: readonly string[]; readonly mcpToolNames: readonly string[] };
}

export interface Anatomy {
    // Tokens per ADEMark segment: system, tools, mcp-tools, injected, params.
    readonly segments: Readonly<Record<string, number>>;
    readonly toolNames: readonly string[];
    readonly mcpToolNames: readonly string[];
}

// Counted with count_tokens on the arm's own OAuth credential (ADEMark counts with an API key; same endpoint and request
// shape, one user message per segment).
const countTokens = async (text: string, token: string): Promise<number> => {
    if (text === "") {
        return 0;
    }
    const response = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "anthropic-version": "2023-06-01", "anthropic-beta": "oauth-2025-04-20" },
        body: JSON.stringify({ model: "claude-opus-5-5", messages: [{ role: "user", content: text }] }),
    });
    const parsed: { input_tokens?: number } = await response.json();
    if (!response.ok || parsed.input_tokens === undefined) {
        throw new Error(`count_tokens answered ${response.status}`);
    }
    return parsed.input_tokens;
};

export const anatomy = async (ademark: Ademark, bodyPath: string, prompt: string, token: string): Promise<Anatomy> => {
    const module: AdemarkAnatomy = await import(join(ademark.dir, "bench/tracks/b/b2-request-anatomy.ts"));
    const split = module.anatomyOf(JSON.parse(await readFile(bodyPath, "utf8")), prompt);
    const segments: Record<string, number> = {};
    for (const segment of split.segments) {
        segments[segment.name] = await countTokens(segment.text, token);
    }
    return { segments, toolNames: split.toolNames, mcpToolNames: split.mcpToolNames };
};
