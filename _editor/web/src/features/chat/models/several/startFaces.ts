import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { spentUntilOf } from "../../../../models/conversations/accounts/runServing";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { startsOf } from "../../../../models/conversations/session/picks/severalStarts";
import { effortsFor } from "../../../../models/providers/effortScale";
import { sendBlockTitle, sendBlockOf } from "../../../../models/providers/sendAvailability";
import { formatReset } from "../../../../models/providers/usage/usageStatus";
import { composerModelReading } from "../../composer/composerModelLabel";

// What one of several starts (severalStarts.ts) is called wherever they are listed: its model as the composer names it, the
// effort it runs at, and what its account reads, where that is not simply room.

export interface StartFace {
    readonly start: Conversation;
    readonly provider: AgentProvider;
    readonly model: string;
    readonly effort: string | undefined;
    /** When the start goes, where its account is spent until then. */
    readonly waits: string | undefined;
    /** What its account reads, where a start only tries it. */
    readonly blocked: string | undefined;
}

export const startFace = (start: Conversation, now: number): StartFace => {
    const { provider, harness, model, effort, thinking, capabilities, servingState } = start.selection;
    const efforts = capabilities.value.effort ? effortsFor(provider.value, model.value, thinking.value, harness.value) : [];
    const until = spentUntilOf(servingState.value, now);
    const block = sendBlockOf(servingState.value);
    return {
        start,
        provider: provider.value,
        model: shortModelLabel(composerModelReading({ provider: provider.value, harness: harness.value, model: model.value, auto: false }).label),
        effort: efforts.find((option) => option.value === effort.value)?.label,
        waits: until === undefined ? undefined : formatReset(Math.round(until / 1_000), now),
        blocked: block === undefined ? undefined : sendBlockTitle(block),
    };
};

/** The conversations the chat's next message starts, the chat's own first. */
export const startFaces = (chat: Conversation, now: number): readonly StartFace[] => startsOf(chat).map((start) => startFace(start, now));
