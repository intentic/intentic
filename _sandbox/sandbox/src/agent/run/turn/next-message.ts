import { estimateTokens } from "@intentic/base/format";
import { type AskNextMessage, freshPaysAt, HANDOFF_CARRY_UNDER, type HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { Services } from "../../../composition.js";
import { conversationProfile, type PersistedAgent, worktreeOf } from "../../../conversations/registry/agents-store.js";
import { nextProfile } from "../../../conversations/registry/pick/standing-pick.js";
import { activityLive, type ConversationState, resting } from "../../../conversations/actor/conversation-state.js";
import { opt } from "../../../opt.js";
import { olderRunner } from "../../../runners/live/runner-calls.js";
import { isLongLived } from "../../../conversations/long-lived/long-lived.js";
import type { ConversationTurn } from "../../../seams/turn-starter.js";
import { withRuntimeHistory } from "../../../sessions/vocabulary/runtime-history.js";
import { handoffHistory } from "../../../sessions/turn-transcript.js";
import { FRESH_OVERHEAD_TOKENS, renderRecord, SUMMARY_TOKENS } from "../../providers/limit-handoff.js";
import { roleModelIsSet } from "../../models/role-model.js";
import { coldSessionOf } from "./cold-trim.js";

// How long the composer waits on another machine before it says nothing of a chat there.
const RUNNER_ANSWER_MS = 4_000;

const settled = (state: ConversationState | undefined): boolean =>
    state === undefined || (resting(state) && !activityLive(state) && state.resume.held?.handoff === undefined);

const tokensOf = (entry: PersistedAgent, state: ConversationState | undefined, sessionId: string): number | undefined =>
    state?.turn.contextTokens ?? (entry.context?.session === sessionId ? entry.context.tokens : undefined);

// The ways on where the session is: whole, trimmed where it reads cold (cold-trim.ts, the same reading), or left for a fresh
// one. Never suggests the fresh one: what it forgets is a person's to give up.
const offerHere = async (services: Services, turn: ConversationTurn, entry: PersistedAgent, state: ConversationState | undefined): Promise<HandoffOffer | undefined> => {
    const { conversationId, sessionId } = turn;
    const cold = await coldSessionOf(services, turn, false, state?.turn);
    const tokens = cold?.estimate.carryTokens ?? tokensOf(entry, state, sessionId!);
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

// The same, of a chat whose session is on a runner: that machine trims it, so that machine says whether it will. No fresh
// session there, which is seeded from the conversation's record: that is kept here, so it would open knowing nothing. Left
// with one way on, nothing is offered.
const offerOnRunner = async (services: Services, runner: string, ask: AskNextMessage): Promise<HandoffOffer | undefined> => {
    try {
        const { offer } = (await services.runnerHub.client(runner)?.nextMessage(ask, { signal: AbortSignal.timeout(RUNNER_ANSWER_MS) })) ?? {};
        if (offer?.trim === undefined) {
            return undefined;
        }
        const { summary: _unseeded, ...ways } = offer;
        return ways;
    } catch (error) {
        if (!olderRunner(error)) {
            services.logger.warn({ err: error, conversationId: ask.conversationId, runner }, "next message: the runner could not say what it starts from");
        }
        return undefined;
    }
};

/**
 * What a large conversation's next message starts from, said before it is sent. Undefined where there is nothing to choose:
 * a small conversation, a running or held turn, or a long-lived one, which starts fresh by its own rules (session-rollover.ts).
 */
export const nextMessageOffer = async (services: Services, conversationId: string): Promise<HandoffOffer | undefined> => {
    const entry = services.agents.entry(conversationId);
    const state = services.conversations.state(conversationId);
    const sessionId = services.conversations.sessionIdOf(conversationId);
    if (entry === undefined || sessionId === undefined || isLongLived(entry.identity) || !settled(state)) {
        return undefined;
    }
    const runner = worktreeOf(entry)?.runner;
    if (runner === undefined) {
        return await offerHere(services, { ...conversationProfile(entry), conversationId, sessionId, prompt: "" }, entry, state);
    }
    if ((tokensOf(entry, state, sessionId) ?? 0) <= HANDOFF_CARRY_UNDER) {
        return undefined;
    }
    const { account, model } = nextProfile(entry);
    return await offerOnRunner(services, runner, { conversationId, sessionId, ...opt("account", account), ...opt("model", model) });
};

/** A runner's answer to the sandbox it works for (offerOnRunner), of the session that sandbox's next turn would resume here. */
export const nextMessageForParent = async (services: Services, { conversationId, sessionId, account, model }: AskNextMessage): Promise<HandoffOffer | undefined> => {
    const entry = services.agents.entry(conversationId);
    const state = services.conversations.state(conversationId);
    if (entry === undefined || !settled(state)) {
        return undefined;
    }
    const turn = { ...conversationProfile(entry), conversationId, sessionId, prompt: "", ...opt("account", account), ...opt("model", model) };
    return await offerHere(services, turn, entry, state);
};
