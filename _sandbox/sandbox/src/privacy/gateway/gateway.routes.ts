import { defineRawRoutes } from "../../http/raw-route-server.js";
import type { Services } from "../../composition.js";
import { logsRoot } from "../../seams/logs-root.js";
import { promptCacheLineOf, recordPromptCache } from "../../logs/prompt-cache-log.js";
import { costOf } from "../../agent/run/settle/turn-settlement.js";
import { usdOf } from "../../agent/run/spend/usd-rates.js";
import { runningPhase } from "../../conversations/actor/conversation-state.js";
import { opt } from "../../opt.js";
import { createCacheBreakTracker } from "./cache-breaks.js";
import { type CacheRefresh, createCacheHold } from "./cache-hold.js";
import { createGatewayRoute } from "./gateway-route.js";
import { relayCredentials } from "../../agent/providers/claude/claude-relay.js";
import { createMcpRoute } from "./mcp-route.js";
import { liveRunOf } from "../../conversations/actor/conversation-holdings.js";
import { leavesFor } from "../../conversations/departure/departure.js";

type GatewayDeps = Pick<Services, "privacyShield" | "logger" | "config" | "claudeStore" | "runnerParent" | "conversations" | "usage">;

// Whether that run is still the conversation's, and neither ending nor being stopped.
const working = ({ conversations }: GatewayDeps, conversationId: string, run: string): boolean => {
    const state = conversations.state(conversationId);
    const phase = state === undefined ? undefined : runningPhase(state);
    return phase !== undefined && phase.stopping === undefined && liveRunOf(conversations, conversationId)?.id === run;
};

// A refresh's row on the ledger, as an idle conversation's refresh leaves one (agent/run/turn/cache-keepwarm.ts).
const recordRefresh = ({ usage, logger }: GatewayDeps, { conversationId, account, model, input, read, written }: CacheRefresh): void => {
    const costUsd = usdOf(model, { input, output: 0, cacheRead: read, cacheWrite: written });
    const billed = costOf({ kind: "usage", ...opt("costUsd", costUsd), inputTokens: input, outputTokens: 0, cacheReadTokens: read, cacheCreationTokens: written });
    void usage
        .record({ provider: "claude", harness: "native", account, model, conversationId, outcome: "ok", purpose: "keep-warm", ...billed })
        .catch((error: unknown) => logger.warn({ err: error, conversationId }, "keep-warm: ledger append failed"));
};

export const gatewayRawRoutes = defineRawRoutes((services: GatewayDeps) => ({
    // The privacy shield's gateway, which masks personal data on its way to an untrusted provider and restores it on
    // the way back; a runtime is pointed here while the shield is on or watching, and a stored Claude account's turn
    // always, for the account's current token to go in place of the one it started with (current-credential.ts).
    "ALL /privacy/gateway/{session}/*": createGatewayRoute({
        shield: services.privacyShield,
        warn: (message, error) => services.logger.warn({ err: error }, message),
        credentials: relayCredentials(services),
        leaves: (conversationId, run) => leavesFor(run, liveRunOf(services.conversations, conversationId)),
        // Where each model request's prompt cache broke, if it did, for `diagnostics cache` (cache-breaks.ts).
        cacheBreaks: {
            tracker: createCacheBreakTracker(),
            record: (entry) =>
                void recordPromptCache(logsRoot(services.config.historyRoot), promptCacheLineOf(entry)).catch((error: Error) =>
                    services.logger.debug({ err: error }, "privacy gateway: a prompt-cache line was not written"),
                ),
        },
        cacheHold: createCacheHold({
            working: (conversationId, run) => working(services, conversationId, run),
            refreshed: (refresh) => recordRefresh(services, refresh),
            ended: (conversationId, why) => services.logger.info({ conversationId, why }, "keep-warm: a running turn's cache is held no longer"),
        }),
    }),
    // Its sibling for MCP: a hooked runtime's turn (Cursor) calls its MCP servers through here while the shield reads
    // it, so what a server answers is masked before the model reads it, and tokens in what the model sends are read
    // back.
    "ALL /privacy/mcp/{session}": createMcpRoute({
        shield: services.privacyShield,
        warn: (message, error) => services.logger.warn({ err: error }, message),
    }),
}));
