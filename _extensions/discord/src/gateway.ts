import { errorMessage } from "@intentic/base/errors";
import { parseJsonOr } from "@intentic/base/json";
import { defaultPhase, type GatewayHooks, runConnectorGateway } from "@intentic/connector-runtime";
import { type Client, REST } from "discord.js";
import {
    type DiscordConnectorConfig,
    discordGatewayState,
    discordHearing,
    ensureDiscordClient,
    liveDiscordClient,
    releaseDiscordClient,
    watchDiscordClient,
} from "./client.js";
import { type ChannelLookup, clientLookup, createDiscordListener, deliverToChannel, restLookup } from "./listener.js";
import { heardReplay } from "./replay.js";
import { activeVoiceSession, joinVoice, leaveVoice, sayInVoice, stopSpeaking, stopVoice, voiceStatus } from "./voice.js";

// Discord gateway: a baked extension's autoStart process. Reconciles a discord.js connection per bot token, dispatches
// messages, holds voice sessions, and exposes the loopback surface `discord-voice` hits; the daemon holds no Discord
// connection itself. The connector runtime shares reconcile/status/shutdown; this file is only what's Discord-specific.

// One string field of a control route's JSON body, empty when it is absent. Only discord-voice posts here (loopback), and
// a body that is not JSON reads as one without the field, which each route refuses as the missing field it is.
// A body that is not JSON carries no field, and the route answers 400 for it.
const fieldOf = (raw: string, key: "channelId" | "text"): string => {
    // SAFETY: JSON.parse yields an object, a primitive or null; only `key` is read, and through String(), so a value
    // of any type is read as text rather than trusted to be it.
    const parsed = parseJsonOr(raw || "{}", undefined) as Partial<Record<typeof key, string>> | null | undefined;
    return String(parsed?.[key] ?? "").trim();
};

type ControlRoutes = NonNullable<GatewayHooks<DiscordConnectorConfig, Client>["routes"]>;

// The discord-voice CLI's loopback routes. Voice reads the first connector's config; multi-bot voice is a ponytail.
const voiceRoutes =
    (ctx: Parameters<typeof joinVoice>[0], firstConfig: () => DiscordConnectorConfig | undefined): ControlRoutes =>
    async (req, body) => {
        const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (path === "/voice/status") {
            return { body: voiceStatus() };
        }
        if (req.method === "POST" && path === "/voice/leave") {
            return { body: await leaveVoice() };
        }
        if (req.method === "POST" && path === "/voice/say") {
            const text = fieldOf(await body(), "text");
            return text === "" ? { status: 400, body: "text required" } : { body: await sayInVoice(text) };
        }
        if (req.method === "POST" && path === "/voice/stop") {
            return { body: stopSpeaking() };
        }
        if (req.method === "POST" && path === "/voice/join") {
            const channelId = fieldOf(await body(), "channelId");
            if (channelId === "") {
                return { status: 400, body: "channelId required" };
            }
            const config = firstConfig();
            return { body: config === undefined ? "No Discord bot is connected: add the Discord capability first." : await joinVoice(ctx, channelId, config) };
        }
        return undefined;
    };

void runConnectorGateway<DiscordConnectorConfig, Client>({
    provider: "discord",
    publishGatewayUrl: true,
    create: (ctx, control) => {
        // Listener's live view of connected bots, keyed by token; two capabilities sharing a token share one client.
        const subscribed = new Map<string, Client>();
        // What ends the watch on each of them, by the same token.
        const watches = new Map<string, () => void>();
        // The voice control surface reads the first connector's config; multi-bot voice is a ponytail.
        let connectors: ReadonlyArray<{ id: string; config: DiscordConnectorConfig }> = [];
        // How much of the agent's work a bot's threads show, from the connector whose token that bot logged in with.
        const progressOf = (client: Client): string | undefined => connectors.find(({ config }) => subscribed.get(config.botToken) === client)?.config.progress;
        const listener = createDiscordListener(ctx, subscribed, { progressOf });
        // (2026-11-27) What Intentic's servers heard for a bot whose owner let them hold it while the sandbox slept,
        // asked once at this start and answered as each bot connects, through the live handler (replay.ts).
        const replay = heardReplay(ctx, listener.onMessage);
        // One REST handle per bot token, for a delivery while no client is connected (no automation holds one), made
        // on first use and kept: each carries its own rate-limit buckets.
        const rests = new Map<string, REST>();
        const restOf = (token: string): REST => {
            const existing = rests.get(token) ?? new REST({ version: "10" }).setToken(token);
            rests.set(token, existing);
            return existing;
        };
        // The connected clients when there are any; else every configured token over REST, so an owner-approved post
        // reaches Discord without the gateway opening (and then holding) a socket nobody else needs.
        const deliveringBots = (): ChannelLookup[] => {
            if (subscribed.size > 0) {
                return [...subscribed.values()].map(clientLookup);
            }
            const tokens = new Set(connectors.map(({ config }) => config.botToken).filter((token) => token !== ""));
            return [...tokens].map((token) => restLookup(restOf(token)));
        };

        const hooks: GatewayHooks<DiscordConnectorConfig, Client> = {
            desired: (entries) => {
                connectors = entries;
                return entries.filter(({ config }) => config.botToken !== "").map(({ config }) => [config.botToken, config] as const);
            },
            keyOf: (config) => config.botToken,
            slotIdOf: (connector) => connector.config.botToken,
            open: async (token) => {
                try {
                    const client = await ensureDiscordClient(token, "listener");
                    subscribed.set(token, client);
                    client.on("messageCreate", listener.onMessage);
                    client.on("interactionCreate", listener.onInteraction);
                    client.on("guildCreate", listener.onGuildJoin);
                    watches.set(
                        token,
                        watchDiscordClient(client, {
                            onChange: () => control.changed(),
                            onLost: (error) => {
                                // The client is no longer the token's live one (so `alive` reflects it), and the fatal
                                // mark blocks a new one until its backoff expires.
                                ctx.log.error({ err: error }, "discord connection ended for good");
                                control.markFatal(token, error.message);
                                control.changed();
                            },
                        }),
                    );
                    const connections = connectors.filter(({ config }) => config.botToken === token).map(({ id }) => id);
                    void replay.connected(client, connections);
                    return client;
                } catch (error) {
                    releaseDiscordClient(token, "listener");
                    throw error;
                }
            },
            close: (token, client) => {
                client.off("messageCreate", listener.onMessage);
                client.off("interactionCreate", listener.onInteraction);
                client.off("guildCreate", listener.onGuildJoin);
                watches.get(token)?.();
                watches.delete(token);
                subscribed.delete(token);
                releaseDiscordClient(token, "listener");
            },
            // Every login failure is fatal; only fixable portal-side, and client.ts already phrases it actionably.
            fatal: (error) => errorMessage(error),
            alive: (token, client) => liveDiscordClient(token) === client,
            hearing: (_token, client) => discordHearing(client),
            // A client the runtime does not hold may still be up for a voice session, or be connecting: the pool knows.
            phase: (connector, view) => (view.handle === undefined ? discordGatewayState(connector.config.botToken) : defaultPhase(view)),
            statusExtras: () => {
                const voice = activeVoiceSession();
                return voice !== undefined ? { voice } : {};
            },
            // Daemon's outbound door (a conversation's reply between turns, an approved post): posts through whichever
            // bot can see the channel, into the conversation's thread when it lives in one (a Discord thread is a channel
            // of its own, so posting there is posting to its id).
            deliver: (channelId, text, thread) => deliverToChannel(deliveringBots(), thread ?? channelId, text),
            // Loopback control surface for the discord-voice CLI; same-container only, so no extra auth beyond that.
            routes: voiceRoutes(ctx, () => connectors[0]?.config),
            // Clients die with the process; only the voice session needs an orderly goodbye.
            shutdown: () => stopVoice(),
        };
        return hooks;
    },
});
