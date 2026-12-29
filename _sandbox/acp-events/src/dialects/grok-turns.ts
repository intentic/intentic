import { z } from "zod";
import { opt } from "../opt.js";
import type { PromptUsage } from "../usage.js";

// How Grok Build says a prompt ended, its `turn_completed` update, and what the prompt used and cost. Read off recorded 1.0.46
// traffic and its source (github.com/xai-org/grok-build, `PromptUsage`). It is the one record of it on every ending: a
// wake-up the agent started itself has no prompt answer to carry one, and the per-call `response_completed` leaves out
// its compactions. The prompt's answer repeats it in `_meta.usage`, which is not read as well.
//
// The figure is the prompt's own, not the session's running total, and it counts tokens as the protocol's `Usage` does,
// the cached ones inside the input. It includes the subagents that had finished by then; one still running (left in the
// background, or stopped along with the prompt) is in no prompt's figure, only in its own session's.
//
// Its cost is xAI's own price for those calls. Grok's rule is to trust one only when it is there and the figure is neither
// partial nor incomplete: a prompt that was stopped or failed, or left a subagent running, has none, and that is unknown
// rather than free.

const TICKS_PER_USD = 1e10;

const count = z.number().int().nonnegative();

const PromptUsageSchema = z
    .looseObject({
        inputTokens: count,
        outputTokens: count,
        cachedReadTokens: count.catch(0),
        cacheCreationTokens: count.catch(0),
        costUsdTicks: z.number().positive().optional().catch(undefined),
        costIsPartial: z.boolean().catch(false),
        usageIsIncomplete: z.boolean().catch(false),
    })
    // A prompt that never reached the model is all zeros: it reports nothing, rather than a turn that cost nothing. One Grok
    // calls incomplete was stopped before its first call was counted, and is kept: its turn has a cost nobody was told.
    .transform(({ inputTokens, outputTokens, cachedReadTokens, cacheCreationTokens, costUsdTicks, costIsPartial, usageIsIncomplete }): PromptUsage | undefined => {
        const totalTokens = inputTokens + outputTokens;
        const costUsd = costUsdTicks === undefined || costIsPartial || usageIsIncomplete ? undefined : costUsdTicks / TICKS_PER_USD;
        return totalTokens === 0 && !usageIsIncomplete
            ? undefined
            : { totalTokens, inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens: cacheCreationTokens, ...opt("costUsd", costUsd) };
    });

export const TurnCompletedSchema = z.looseObject({ sessionUpdate: z.literal("turn_completed"), usage: PromptUsageSchema.optional().catch(undefined) });
