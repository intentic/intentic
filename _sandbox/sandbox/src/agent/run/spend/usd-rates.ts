import type { ModelUsage } from "@anthropic-ai/claude-agent-sdk";
import { type TokenCounts, weightedTokens } from "./burn-weight.js";

/* WHAT ONE INPUT-TOKEN EQUIVALENT COSTS, per model, as Claude Code's own results price it. burn-weight.ts weighs the four
   token kinds in the providers' price ratios, so a model's dollars are its weighted tokens times one rate, and every
   result's per-model accounting (`modelUsage[model].costUSD`) teaches that rate. Learned from every result the daemon
   reads, whatever the turn, and kept in memory: until a model's first result on this daemon its rate is unknown.

   Two readers: the meter line (meter-line.ts) says a turn's spend in dollars, and a stream that ended without a result
   prices what it still owes (message-tally.ts owedFrames). Before 2026-12-15 that owed frame carried tokens only, so a
   turn a provider outage ended after an hour of work was filed at $0 and `agents show` read the conversation as spending
   a quarter of what it did (#74). */

const usdPerWeighted = new Map<string, number>();

/** A model id without its context-window suffix (`claude-opus-5-5[1m]` to `claude-opus-5-5`), the form a message names. */
export const apiModel = (model: string): string => model.replace(/\[[^\]]*\]$/u, "");

/** Learns each priced model's rate from a result's per-model accounting. */
export const learnUsdRates = (usage: Readonly<Record<string, ModelUsage>>): void => {
    for (const [model, row] of Object.entries(usage)) {
        const weighted = weightedTokens({ input: row.inputTokens, output: row.outputTokens, cacheRead: row.cacheReadInputTokens, cacheWrite: row.cacheCreationInputTokens });
        if (row.costUSD > 0 && weighted > 0) {
            usdPerWeighted.set(apiModel(model), row.costUSD / weighted);
        }
    }
};

/** What these tokens of this model cost, in dollars; undefined while no result has priced the model. */
export const usdOf = (model: string, counts: TokenCounts): number | undefined => {
    const rate = usdPerWeighted.get(apiModel(model));
    return rate === undefined ? undefined : weightedTokens(counts) * rate;
};

/** Every learned rate dropped: a suite's clean slate. */
export const resetUsdRates = (): void => {
    usdPerWeighted.clear();
};
