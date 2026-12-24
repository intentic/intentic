import { defineRawRoutes } from "../../http/raw-route-server.js";
import type { Services } from "../../composition.js";
import { logsRoot } from "../../seams/logs-root.js";
import { promptCacheLineOf, recordPromptCache } from "../../logs/prompt-cache-log.js";
import { createCacheBreakTracker } from "./cache-breaks.js";
import { createGatewayRoute } from "./gateway-route.js";
import { relayCredentials } from "../../agent/providers/claude/claude-relay.js";
import { createMcpRoute } from "./mcp-route.js";
import { liveRunOf } from "../../conversations/actor/conversation-holdings.js";
import { leavesFor } from "../../conversations/departure/departure.js";

export const gatewayRawRoutes = defineRawRoutes((services: Pick<Services, "privacyShield" | "logger" | "config" | "claudeStore" | "runnerParent" | "conversations">) => ({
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
    }),
    // Its sibling for MCP: a hooked runtime's turn (Cursor) calls its MCP servers through here while the shield reads
    // it, so what a server answers is masked before the model reads it, and tokens in what the model sends are read
    // back.
    "ALL /privacy/mcp/{session}": createMcpRoute({
        shield: services.privacyShield,
        warn: (message, error) => services.logger.warn({ err: error }, message),
    }),
}));
