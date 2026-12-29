import { errorMessage } from "@intentic/base/errors";
import {
    type Channel,
    Client,
    type CloseEvent,
    DiscordAPIError,
    DiscordjsError,
    DiscordjsErrorCodes,
    GatewayCloseCodes,
    GatewayIntentBits,
    Partials,
    Status,
} from "discord.js";

export interface DiscordConnectorConfig {
    readonly provider: string;
    readonly botToken: string;
    readonly voiceLanguage?: string;
    // How much of the agent's work a thread's status card shows: "steps" (the default), "quiet" or "off".
    readonly progress?: string;
}

// The gateway's discord.js clients, one connection per bot token, shared by the text listener and the voice
// session manager, each alive only while at least one consumer needs it. A module singleton pool: both consumers
// reach it directly. discord.js owns resume/backoff for a live session; a failed login clears that token's slot
// so the next reconcile tick retries.

type Consumer = "listener" | "voice";

interface Slot {
    readonly token: string;
    readonly client: Client;
    readonly ready: Promise<Client>;
    readonly consumers: Set<Consumer>;
    // Why Discord ended this client's connection for good; discord.js never connects it again.
    lost?: Error;
}

// One live slot per token. A lost one stays beside it for as long as a consumer holds its client, so a call keeps its own
// client while the listener is given a new one.
const slots = new Set<Slot>();
const liveSlot = (token: string): Slot | undefined => [...slots].find((slot) => slot.token === token && slot.lost === undefined);

const TOKEN_REJECTED = "Discord rejected the bot token: check the capability's botToken";
const INTENTS_REFUSED = "Discord refused the gateway intents: enable the Message Content privileged intent (Developer Portal → Bot)";

// The close codes discord.js does not come back from, as what the owner can do about each. The rest of them say the
// connector itself asked wrongly.
const CLOSED_FOR_GOOD: Readonly<Record<number, string>> = {
    [GatewayCloseCodes.AuthenticationFailed]: TOKEN_REJECTED,
    [GatewayCloseCodes.DisallowedIntents]: INTENTS_REFUSED,
    [GatewayCloseCodes.ShardingRequired]: "Discord wants this bot's connection split up, since it is in too many servers for one: give this sandbox a bot of its own",
};
const closedForGood = (code: number): Error =>
    new Error(CLOSED_FOR_GOOD[code] ?? `Discord ended the connection and will not take another like it (${GatewayCloseCodes[code] ?? "code"} ${code}): the Discord extension needs an update`);

export const ensureDiscordClient = (token: string, consumer: Consumer): Promise<Client> => {
    const existing = liveSlot(token);
    if (existing !== undefined) {
        existing.consumers.add(consumer);
        return existing.ready;
    }
    const client = new Client({
        intents: [
            GatewayIntentBits.Guilds,
            GatewayIntentBits.GuildMessages,
            GatewayIntentBits.MessageContent,
            GatewayIntentBits.GuildVoiceStates,
            GatewayIntentBits.DirectMessages,
        ],
        // DM channels arrive partial (no cache warm-up event), without this, DM messageCreate is dropped.
        partials: [Partials.Channel],
    });
    const slot: Slot = {
        token,
        client,
        consumers: new Set([consumer]),
        ready: client.login(token).then(
            () => client,
            (error: unknown) => {
                void client.destroy();
                slots.delete(slot);
                // A login the gateway closed on heard the code first; discord.js's own error for it is only a sentence.
                throw slot.lost ?? loginFailure(error);
            },
        ),
    };
    client.on("shardDisconnect", ({ code }) => {
        slot.lost = closedForGood(code);
    });
    slots.add(slot);
    return slot.ready;
};

// What Discord answered, or null when it says the id names nothing this bot can see (or no longer exists). Any other
// failure (an outage, a rate limit) throws, since it says nothing about what the bot may see.
export const orNothing = <T>(answer: Promise<T>): Promise<T | null> =>
    answer.catch((error: unknown) => {
        if (error instanceof DiscordAPIError && [400, 403, 404].includes(error.status)) {
            return null;
        }
        throw error;
    });

export const visibleChannel = (client: Client, channelId: string): Promise<Channel | null> => orNothing(client.channels.fetch(channelId));

// Whether what is said to the bot reaches this client now. Its shards say so: `isReady()` stays true from the first
// connect on, through every later drop (discord.js 14).
export const discordHearing = (client: Client): boolean => client.ws.shards.size > 0 && client.ws.shards.every(({ status }) => status === Status.Ready);

// The client a token's bot is connected or connecting with; undefined once Discord ended its connection for good.
export const liveDiscordClient = (token: string): Client | undefined => liveSlot(token)?.client;

// Live gateway state for the status snapshot, a probe over the pool.
export const discordGatewayState = (token: string): "ready" | "connecting" | "disconnected" => {
    const client = liveDiscordClient(token);
    if (client === undefined) {
        return "disconnected";
    }
    return discordHearing(client) ? "ready" : "connecting";
};

export interface DiscordClientNews {
    // `discordHearing` turned.
    readonly onChange: () => void;
    // Discord ended the connection for good; the client is no longer its token's live one.
    readonly onLost: (error: Error) => void;
}

// Tells what becomes of a client's connection, until the answer is called.
export const watchDiscordClient = (client: Client, { onChange, onLost }: DiscordClientNews): (() => void) => {
    let hearing = discordHearing(client);
    const look = (): void => {
        const now = discordHearing(client);
        if (now !== hearing) {
            hearing = now;
            onChange();
        }
    };
    const lost = ({ code }: CloseEvent): void => onLost(closedForGood(code));
    client.on("shardReady", look).on("shardResume", look).on("shardReconnecting", look).on("shardDisconnect", lost);
    return () => void client.off("shardReady", look).off("shardResume", look).off("shardReconnecting", look).off("shardDisconnect", lost);
};

export const releaseDiscordClient = (token: string, consumer: Consumer): void => {
    const slot = [...slots].find((each) => each.token === token && each.consumers.has(consumer));
    if (slot === undefined) {
        return;
    }
    slot.consumers.delete(consumer);
    if (slot.consumers.size > 0) {
        return;
    }
    slots.delete(slot);
    const ended = slot.client.destroy();
    // An answer still being written posts through this client's REST, which needs no connection but does need the token
    // `destroy` takes from it; Discord ending the connection says nothing against the answer.
    if (slot.lost !== undefined) {
        void ended.then(() => slot.client.rest.setToken(slot.token));
    }
};

// Map discord.js login rejections onto messages a user can act on. All are FATAL: retrying with the same token/portal
// state can never succeed. A token REST refuses (401) is discord.js's own coded error.
const loginFailure = (error: unknown): Error => {
    if (error instanceof DiscordjsError && error.code === DiscordjsErrorCodes.TokenInvalid) {
        return new Error(TOKEN_REJECTED);
    }
    if (error instanceof DiscordjsError && error.code === DiscordjsErrorCodes.DisallowedIntents) {
        return new Error(INTENTS_REFUSED);
    }
    return error instanceof Error ? error : new Error(errorMessage(error));
};
