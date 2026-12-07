import type { HookCallback, ModelUsage, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { TurnHookList } from "../hook-timing.js";
import { weightedTokens } from "./burn-weight.js";
import { MessageTally } from "./message-tally.js";

/* THE HARNESS'S METER LINE (decide/experiments.ts meterLine): one short line after a tool result saying what the turn has
   spent so far: how full the context is against the model's window, what the turn cost, and how long it has run.
   Neither Claude Code nor the guidance says any of it, so a model cannot pace itself against a window or a budget it
   never sees. Borrowed from FreeHand's status line (arXiv 2612.02442, runtime/agent.py status_line()), which appends
   `[harness] turn 12 | context 84,210 / 200,000 tokens | … | $1.23 | 14.2 min elapsed` after every step.

   Fed by the turn's stream (claude-code-stream.ts hands it every SDK message) and said by a PostToolUse hook: the bundled
   CLI (2.1.337) folds a hook's additionalContext into that call's own tool_result, as a `<system-reminder>` after its
   output ("PostToolUse:Bash hook additional context: …"), kept in the session's history like the result itself. So the
   line lands at the context's tail and every later request carries it where it was written, never rewriting the cached
   prefix (e2e/meter-line-wire.e2e.test.ts reads both off what the CLI sends). A line equal to the last one said is not
   said again: parallel calls finishing together, or a stream that has not caught up, add nothing new. */

const PREFIX = "[harness]";

// What results taught this daemon about each model: its window, keyed by the turn's model as asked (an `[1m]` suffix
// keeps a long-window session apart from a standard one on the same API model), and what one input-token equivalent costs
// in dollars, keyed by the API's model id (burn-weight.ts weighs the four kinds in the providers' own price ratios, so a
// model's dollars are its weighted tokens times one rate). In memory: until a model's first result on this daemon its
// window goes unsaid and its spend is said in input-token equivalents.
const windows = new Map<string, number>();
const usdPerWeighted = new Map<string, number>();

// A model id without its context-window suffix (`claude-opus-5-5[1m]` to `claude-opus-5-5`), the form a message names.
const apiModel = (model: string): string => model.replace(/\[[^\]]*\]$/u, "");

/** What one line says; each absent part is left out rather than guessed. */
export interface MeterReading {
    // The last main-thread request's whole input (uncached, cache read and cache write): the context it sent.
    readonly contextTokens: number | undefined;
    readonly window: number | undefined;
    // In dollars where every model the turn spent on has a known rate; else its input-token equivalents.
    readonly usd: number | undefined;
    readonly weighted: number;
    readonly elapsedMs: number;
}

// A count in the fewest tokens that still read it: 950, 84.2k, 200k, 1.24M.
const compact = (count: number): string => {
    if (count < 1000) {
        return String(Math.round(count));
    }
    return count < 1_000_000 ? `${String(Number((count / 1000).toFixed(1)))}k` : `${String(Number((count / 1_000_000).toFixed(2)))}M`;
};

const contextPart = (reading: MeterReading): string | undefined => {
    if (reading.contextTokens === undefined) {
        return undefined;
    }
    const of = reading.window === undefined ? "" : ` / ${compact(reading.window)}`;
    return `context ${compact(reading.contextTokens)}${of} tokens`;
};

/** The line itself, about thirty tokens: `[harness] context 84.2k / 200k tokens · turn spend $1.23 · 14.2 min elapsed`. */
export const meterText = (reading: MeterReading): string => {
    const spend = reading.usd === undefined ? `${compact(reading.weighted)} input-token equivalents` : `$${reading.usd.toFixed(2)}`;
    const parts = [contextPart(reading), `turn spend ${spend}`, `${(reading.elapsedMs / 60_000).toFixed(1)} min elapsed`];
    return `${PREFIX} ${parts.filter((part) => part !== undefined).join(" · ")}`;
};

// The window a result reports for the model the main thread last sent to, or its only model's: the pairing the stream's
// own context frame makes (claude-code-stream.ts onResult).
const windowOf = (usage: Readonly<Record<string, ModelUsage>>, model: string | undefined): number | undefined =>
    (model === undefined ? undefined : usage[model]?.contextWindow) ?? Object.values(usage)[0]?.contextWindow;

/** One turn's meter: fed every SDK message the turn's stream reads, asked for a line at each tool result. */
export class MeterLine {
    private contextTokens: number | undefined;
    private contextModel: string | undefined;
    // Every message's tokens once (spend/message-tally.ts), the in-process helpers' included, weighed per model.
    private readonly tally = new MessageTally(undefined);
    private readonly spent = new Map<string, number>();
    private said: string | undefined;

    // `model` is the turn's model as asked (TurnSpec.model), which keys the window it learns; `startedAt` when the turn
    // began, which the elapsed minutes count from.
    constructor(
        private readonly model: string | undefined,
        private readonly startedAt: number = Date.now(),
    ) {}

    observe(message: SDKMessage): void {
        if (message.type === "stream_event" && message.parent_tool_use_id === null && message.event.type === "message_start") {
            const { usage, model } = message.event.message;
            this.contextTokens = usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
            this.contextModel = model;
        } else if (message.type === "assistant") {
            const added = this.tally.take(message.message.id, message.message.usage);
            const model = apiModel(message.message.model);
            this.spent.set(model, (this.spent.get(model) ?? 0) + (added === undefined ? 0 : weightedTokens(added)));
        } else if (message.type === "result") {
            this.learn(message.modelUsage);
        }
    }

    // A result's per-model accounting: the window of the model the main thread sent to, and each priced model's rate.
    private learn(usage: Readonly<Record<string, ModelUsage>>): void {
        const window = windowOf(usage, this.contextModel);
        const key = this.model ?? this.contextModel;
        if (window !== undefined && window > 0 && key !== undefined) {
            windows.set(key, window);
        }
        for (const [model, row] of Object.entries(usage)) {
            const weighted = weightedTokens({ input: row.inputTokens, output: row.outputTokens, cacheRead: row.cacheReadInputTokens, cacheWrite: row.cacheCreationInputTokens });
            if (row.costUSD > 0 && weighted > 0) {
                usdPerWeighted.set(apiModel(model), row.costUSD / weighted);
            }
        }
    }

    private usd(): number | undefined {
        let total = 0;
        for (const [model, weighted] of this.spent) {
            const rate = usdPerWeighted.get(model);
            if (rate === undefined) {
                return undefined;
            }
            total += weighted * rate;
        }
        return total;
    }

    reading(now: number = Date.now()): MeterReading {
        const key = this.model ?? this.contextModel;
        return {
            contextTokens: this.contextTokens,
            window: key === undefined ? undefined : windows.get(key),
            usd: this.usd(),
            weighted: [...this.spent.values()].reduce((sum, weighted) => sum + weighted, 0),
            elapsedMs: Math.max(0, now - this.startedAt),
        };
    }

    /** The line to say now, or undefined where it would repeat the last one said. */
    line(now: number = Date.now()): string | undefined {
        const text = meterText(this.reading(now));
        if (text === this.said) {
            return undefined;
        }
        this.said = text;
        return text;
    }

    /** The hooks that say it: after every main-thread tool result, failed ones included. A call an in-process subagent
     *  made (`agent_id` set) is left alone, since the figures are the main thread's. */
    hooks(): TurnHookList {
        const say: HookCallback = async (input) => {
            if (input.agent_id !== undefined || (input.hook_event_name !== "PostToolUse" && input.hook_event_name !== "PostToolUseFailure")) {
                return {};
            }
            const text = this.line();
            return text === undefined ? {} : { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: text } };
        };
        return { PostToolUse: [{ hooks: [say] }], PostToolUseFailure: [{ hooks: [say] }] };
    }
}

/** Every model fact the meter learned dropped: a suite's clean slate. */
export const resetMeterFacts = (): void => {
    windows.clear();
    usdPerWeighted.clear();
};
