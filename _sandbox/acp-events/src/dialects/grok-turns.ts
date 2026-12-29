import type { Usage } from "@agentclientprotocol/sdk/unstable";
import { z } from "zod";

// How Grok Build says a prompt ended, its `turn_completed` update, and what the prompt used. Read off recorded 1.0.46
// traffic and its source (github.com/xai-org/grok-build, `PromptUsage`). It is the one record of it on every ending: a
// wake-up the agent started itself has no prompt answer to carry one, and the per-call `response_completed` leaves out
// its compactions. The prompt's answer repeats it in `_meta.usage`, which is not read as well.
//
// The figure is the prompt's own, not the session's running total, and it counts tokens as the protocol's `Usage` does,
// the cached ones inside the input. It includes the subagents that had finished by then; one still running (left in the
// background, or stopped along with the prompt) is in no prompt's figure, only in its own session's.

const count = z.number().int().nonnegative();

const PromptUsageSchema = z
    .looseObject({
        inputTokens: count,
        outputTokens: count,
        cachedReadTokens: count.catch(0),
        cacheCreationTokens: count.catch(0),
    })
    // A prompt that never reached the model is all zeros: it reports nothing, rather than a turn that cost nothing.
    .transform(({ inputTokens, outputTokens, cachedReadTokens, cacheCreationTokens }): Usage | undefined =>
        inputTokens + outputTokens === 0
            ? undefined
            : { totalTokens: inputTokens + outputTokens, inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens: cacheCreationTokens },
    );

export const TurnCompletedSchema = z.looseObject({ sessionUpdate: z.literal("turn_completed"), usage: PromptUsageSchema.optional().catch(undefined) });
