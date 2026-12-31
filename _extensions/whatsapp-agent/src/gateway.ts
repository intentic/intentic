import { join } from "node:path";
import { type GatewayHooks, connectorGateway } from "@intentic/connector-runtime";
import { type AgentConnection, AgentRecordsSchema, FatalAgentError, openAgentConnection } from "./client.js";
import { createAgentListener } from "./listener.js";
import { createControlRoutes } from "./routes.js";

// WhatsApp Agent gateway process (autoStart, contributes.processes): one long poll per agent card against
// /listeners/whatsapp-agent/state. It connects as soon as a card exists, automations or not, so the card says at once
// whether its key works, and the poll's offset keeps up: an automation switched on later answers what comes next
// rather than a backlog. The shared connector runtime does the reconcile, status, health and shutdown; this is the
// agent-specific part, and the loopback control surface the `whatsapp-agent` CLI drives.

export interface AgentConnectorConfig {
    readonly provider: string;
    readonly apiKey: string;
}

export const startProcess = connectorGateway<AgentConnectorConfig, AgentConnection>(import.meta, {
    provider: "whatsapp-agent",
    connectWithoutAutomations: true,
    publishGatewayUrl: true,
    create: (ctx, control) => {
        const connections = new Map<string, AgentConnection>();
        const records = ctx.api.document("agents.json", { parse: (raw) => AgentRecordsSchema.safeParse(raw).data, fallback: () => ({}) });
        const listener = createAgentListener(ctx, () => connections);
        const hooks: GatewayHooks<AgentConnectorConfig, AgentConnection> = {
            desired: (entries) => entries.filter(({ config }) => config.apiKey !== "").map(({ id, config }) => [id, config] as const),
            // The key is the connection: a new key reconnects, and is a new agent as far as the offset goes.
            keyOf: (config) => config.apiKey,
            open: async (id, config) => {
                const connection = await openAgentConnection({
                    slotId: id,
                    apiKey: config.apiKey,
                    records,
                    onSaveError: (error) => ctx.log.warn({ err: error, capabilityId: id }, "whatsapp-agent: where the poll stands was not saved"),
                });
                connections.set(id, connection);
                connection.listen(
                    (page) => listener.onPage(connection, page),
                    (error) => {
                        // The loop has closed the connection; the fatal mark holds the key back until its backoff ends.
                        ctx.log.error({ err: error, capabilityId: id }, "whatsapp-agent poll stopped");
                        control.markFatal(config.apiKey, error.message);
                        control.changed();
                    },
                    (error, waitMs) => ctx.log.warn({ err: error, capabilityId: id, waitMs }, "whatsapp-agent poll failed; retrying"),
                );
                return connection;
            },
            close: async (id, connection, reason) => {
                if (connections.get(id) === connection) {
                    connections.delete(id);
                }
                // A card removed or given another key: its record goes too, so the same key added again starts afresh.
                if (reason === "superseded") {
                    await connection.forget();
                    return;
                }
                connection.close();
            },
            alive: (_id, connection) => connection.alive(),
            fatal: (error) => (error instanceof FatalAgentError ? error.message : undefined),
            deliver: (channelId, text) => listener.deliver(channelId, text),
            routes: createControlRoutes({ connections: () => connections, say: listener.say, mediaDir: join(ctx.api.stateDir, "media"), log: ctx.log }),
            shutdown: (wired) => {
                for (const connection of wired.values()) {
                    connection.close();
                }
                listener.stopAll();
            },
        };
        return hooks;
    },
});
