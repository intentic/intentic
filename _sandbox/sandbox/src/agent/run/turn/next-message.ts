import { estimateTokens } from "@intentic/base/format";
import { freshPaysAt, type HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { Services } from "../../../composition.js";
import { conversationProfile } from "../../../conversations/registry/agents-store.js";
import { takesFreshStart } from "../../../conversations/registry/projection/agent-summary.js";
import { activityLive, resting } from "../../../conversations/actor/conversation-state.js";
import { withRuntimeHistory } from "../../../sessions/vocabulary/runtime-history.js";
import { handoffHistory } from "../../../sessions/turn-transcript.js";
import { FRESH_OVERHEAD_TOKENS, renderRecord, SUMMARY_TOKENS } from "../../providers/limit-handoff.js";
import { roleModelIsSet } from "../../models/role-model.js";
import { coldSessionOf } from "./cold-trim.js";

/**
 * What a large conversation's next message starts from, said before it is sent: the session trimmed where it has gone cold
 * (cold-trim.ts, the same reading), else the session as it is, and a fresh one instead of either. Never suggests the fresh
 * one: what it forgets is a person's to give up. Undefined where there is nothing to choose.
 */
export const nextMessageOffer = async (services: Services, conversationId: string): Promise<HandoffOffer | undefined> => {
    const entry = services.agents.entry(conversationId);
    const state = services.conversations.state(conversationId);
    const sessionId = services.conversations.sessionIdOf(conversationId);
    if (entry === undefined || sessionId === undefined || !takesFreshStart(entry)) {
        return undefined;
    }
    if (state !== undefined && (!resting(state) || activityLive(state) || state.resume.held?.handoff !== undefined)) {
        return undefined;
    }
    const turn = { ...conversationProfile(entry), conversationId, sessionId, prompt: "" };
    const cold = await coldSessionOf(services, turn, false, state?.turn);
    const tokens = cold?.estimate.carryTokens ?? state?.turn.contextTokens ?? (entry.context?.session === sessionId ? entry.context.tokens : undefined);
    if (tokens === undefined || freshPaysAt(tokens) === undefined) {
        return undefined;
    }
    const rows = await handoffHistory(services, turn);
    const opening = (cold?.estimate.overhead ?? FRESH_OVERHEAD_TOKENS) + estimateTokens(withRuntimeHistory("", rows, conversationId));
    // `reads` only where a model writes a summary: without one the fresh session opens on the latest messages alone.
    const summarized = await roleModelIsSet(services, "handoff-summary");
    return {
        suggested: cold === undefined ? "carry" : "trim",
        basis: "size",
        carry: { tokens },
        ...(cold === undefined ? {} : { trim: { tokens: cold.estimate.trimTokens, cleared: cold.estimate.cleared } }),
        summary: summarized
            ? { tokens: opening + SUMMARY_TOKENS, reads: estimateTokens(renderRecord(rows, Number.POSITIVE_INFINITY)) }
            : { tokens: opening },
    };
};
