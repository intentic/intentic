import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { KeepWarm, PromptFingerprint } from "@intentic/sandbox-contract/schemas/keep-warm";
import type { Services } from "../../../composition.js";
import { deadlineKind, deadlines, type Deadlines } from "../../../conversations/actor/conversation-deadline.js";
import type { Holding } from "../../../conversations/actor/conversation-holdings.js";
import { startAnchor } from "../../../conversations/worktrees/isolation.js";
import type { ProviderDeps } from "../../../runtimes/runtime-table.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import type { AgentRequest } from "../../providers/agent-request.js";
import type { WarmReplay } from "../../providers/provider-module.js";

// The request a settled turn leaves, which keep-warm (cache-keepwarm.ts) sends again to refresh the prompt cache it was
// served from: what is kept of it, for whom, and until when. Let go as that cache goes cold, since nothing can refresh it
// then and most conversations never have another turn. With it, what a turn says of the hold it picked up (keptWarmOf).

// What a settled turn leaves to refresh its cache by: its provider's replay, and what the hold checks it against.
export interface Keepable extends WarmReplay {
    readonly provider: AgentProvider;
    readonly harness: RoutedTurn["harness"];
    readonly account: string;
    // The session the turn ended on; a refresh forks it, and a conversation that moved on has nothing here to keep.
    readonly sessionId: string;
    readonly fingerprint: PromptFingerprint | undefined;
}

/** Each conversation's request, by its last settled turn. */
export const KEEPABLE: Holding<Keepable> = { name: "keepable" };
// When each settled turn's request is let go: as the cache it would refresh goes cold.
const COLD = deadlineKind("keep-warm request");

/** A look at a hold that cannot act yet (a turn about to start keeps the cache itself) comes again this much later. */
export const BUSY_RETRY_MS = 15_000;

/** The hold standing on this conversation's cache, undefined once it ended. */
export const liveHold = (deps: Pick<Services, "conversations">, conversationId: string): KeepWarm | undefined => {
    const kept = deps.conversations.state(conversationId)?.keepWarm;
    return kept?.ended === undefined ? kept : undefined;
};

type RequestDeps = Pick<Services, "conversations" | "logger">;

const coldOf = (deps: RequestDeps): Deadlines =>
    deadlines(deps.conversations, COLD, (conversationId, error) => deps.logger.warn({ err: error, conversationId }, "keep-warm: letting a cold request go failed"));

/**
 * Lets a settled turn's request go once its cache is cold, and until then looks again as the cache next expires. The
 * request carries the turn's whole tool set, in-process MCP servers and all, since the tool list is part of the prefix a
 * refresh sends; nothing can be armed on a cold cache, yet it stood until the conversation's next turn, which most never
 * have (2026-12-22: 0.4 MB a conversation with five servers mounted). The state's `keepable` stays, so the card goes on
 * saying the cache went cold rather than that it could not have been kept.
 */
export const releaseColdRequest = (deps: RequestDeps, conversationId: string, now: number = Date.now()): void => {
    const cache = deps.conversations.state(conversationId)?.turn.promptCache;
    const expiresAt = cache === undefined ? now : cache.at + cache.ttlMs;
    if (expiresAt <= now && liveHold(deps, conversationId) === undefined) {
        coldOf(deps).clear(conversationId);
        deps.conversations.holdings(KEEPABLE).drop(conversationId);
        return;
    }
    // A hold on a cache that expired under it ends at its own look, which still reads the request.
    const lookAt = expiresAt > now ? expiresAt : now + BUSY_RETRY_MS;
    coldOf(deps).set(conversationId, lookAt, async () => releaseColdRequest(deps, conversationId), now);
};

/**
 * What a settled turn leaves to keep its cache by, or undefined: a spawned child, a runtime or provider that cannot, a
 * credential it cannot spend, or a turn whose placement ended under it (its mount anchor gone, so its execution no
 * longer stands). Asked in the turn's `finally`, before it is settled, so it never throws: keeping a cache is a nicety,
 * and a refusal here must not keep the turn from being settled, nor have it reported as that refusal.
 */
export const keepableOf = (
    deps: ProviderDeps & Pick<Services, "providerModules" | "logger">,
    turn: {
        readonly input: RoutedTurn;
        readonly request: AgentRequest;
        readonly account: string | undefined;
        readonly sessionId: string | undefined;
        readonly fingerprint: PromptFingerprint | undefined;
        readonly spawned: boolean;
    },
): Keepable | undefined => {
    const { input, request, account, sessionId } = turn;
    if (turn.spawned || account === undefined || sessionId === undefined || !capabilitiesOf(input.agent, input.harness).warm) {
        return undefined;
    }
    let replay: WarmReplay | undefined;
    try {
        replay = deps.providerModules.find((module) => module.id === input.agent)?.warm?.keepable(deps, { request, account, sessionId, anchor: startAnchor });
    } catch (error) {
        deps.logger.warn({ err: error, conversationId: input.conversationId }, "keep-warm: the settled turn's cache cannot be kept");
        return undefined;
    }
    return replay === undefined ? undefined : { ...replay, provider: input.agent, harness: input.harness, account, sessionId, fingerprint: turn.fingerprint };
};

/** Files a settled turn's keepable, or forgets the last one when this turn left nothing to keep; the conversation's state says which, with the refreshes its provider's prices allow. */
export const noteKeepable = (
    deps: Pick<Services, "conversations" | "logger" | "providerModules">,
    conversationId: string,
    keepable: Keepable | undefined,
    now: number = Date.now(),
): void => {
    const { conversations } = deps;
    const ttlMs = conversations.state(conversationId)?.turn.promptCache?.ttlMs;
    const warm = keepable === undefined ? undefined : deps.providerModules.find((module) => module.id === keepable.provider)?.warm;
    if (keepable === undefined || warm === undefined || ttlMs === undefined) {
        coldOf(deps).clear(conversationId);
        conversations.holdings(KEEPABLE).drop(conversationId);
        conversations.send(conversationId, { kind: "keepable-noted", keepable: undefined });
        return;
    }
    conversations.holdings(KEEPABLE).hold(conversationId, conversationId, keepable);
    conversations.send(conversationId, { kind: "keepable-noted", keepable: { budget: warm.budget(ttlMs) } });
    releaseColdRequest(deps, conversationId, now);
};

/** Whether this conversation still holds the request its last turn sent, and when that is next looked at. */
export const heldRequestOf = (deps: RequestDeps, conversationId: string): { readonly held: boolean; readonly lookAt: number | undefined } => ({
    held: deps.conversations.holdings(KEEPABLE).get(conversationId) !== undefined,
    lookAt: coldOf(deps).at(conversationId),
});

/** Clears every request's deadline, for a daemon shutting down. */
export const stopColdRequests = (deps: RequestDeps): void => coldOf(deps).clearAll();

// A turn's first cache reading names the hold it picked up, which the transcript turns into its receipt.
export const keptWarmOf = (services: Pick<Services, "conversations">, conversationId: string, event: AgentEvent): AgentEvent => {
    if (event.kind !== "prompt_cache") {
        return event;
    }
    const kept = services.conversations.state(conversationId)?.turn.keptWarm;
    return kept === undefined ? event : { ...event, kept };
};
