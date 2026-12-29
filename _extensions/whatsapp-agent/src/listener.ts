import {
    chatRings,
    declaredMessageLimit,
    deliverChunked,
    type GatewayCtx,
    GatewayRefusal,
    HISTORY_LIMIT,
    type ListenerHistoryEntry,
    type ListenerMessage,
    listenerSender,
    paintReply,
    recentKeys,
    tablesToCode,
    toWhatsAppText,
    typingHeartbeat,
} from "@intentic/connector-runtime";
import { type InboundMedia, type InboundMessage, MEDIA_KINDS, type MediaKind, type UpdatesPage } from "./api.js";
import type { AgentConnection } from "./client.js";

// Inbound half of the gateway: every message the owner writes in an agent's chat becomes a dispatch, always addressed
// to us (nobody else can write there), and its answer is sent back whole when the turn ends, the way the linked
// device's is: the Agent Platform has no edits for a status card to live in, and a reaction is something only the owner
// can send. While the agent works, the message shows as read and the chat says "typing…".
//
// The chat's channel is the card's id, so a delivery between turns reaches the agent the conversation lives in even
// when one owner has several. Context is what this process has seen go by in the chat, its own replies included; the
// API has no history to read, and a restart empties it.

const WHATSAPP_AGENT_MAX = declaredMessageLimit(new URL("../intentic-extension.json", import.meta.url), "whatsapp-agent");
// WhatsApp drops "typing…" after 25 s, or when the reply lands.
const TYPING_EVERY_MS = 20_000;
// Agents per owner are capped at five by WhatsApp; a few more rings is room for cards replaced since.
const HISTORY_CHATS_MAX = 20;
// Messages whose words are kept by id, so a quote of one can say what it quoted.
const QUOTED_MAX = 500;

export const NO_CREATOR =
    "This WhatsApp agent has not heard from its owner yet, so it has no one to write to: WhatsApp lets an agent message only the person who created it, and says who that is with their first message. Write to the agent once from WhatsApp, then try again.";

// The media object a message carries, under the field its type names.
const mediaOf = (message: InboundMessage): { readonly kind: MediaKind; readonly media: InboundMedia } | undefined => {
    for (const kind of MEDIA_KINDS) {
        const media = message[kind];
        if (media !== undefined) {
            return { kind, media };
        }
    }
    return undefined;
};

// What a file is called when the owner sent no words with it.
const markerOf = (kind: MediaKind, media: InboundMedia): string => {
    if (kind === "audio") {
        return media.voice === true ? "voice note" : "audio";
    }
    if (kind === "document") {
        return `file: ${media.filename ?? "document"}`;
    }
    return kind === "image" ? "photo" : kind;
};

// The words of a message, or what it is when it carries none: "[voice note]", "[file: invoice.pdf]".
export const contentOf = (message: InboundMessage): string => {
    if (message.text !== undefined) {
        return message.text.body;
    }
    const found = mediaOf(message);
    if (found === undefined) {
        return `[${message.type}]`;
    }
    return found.media.caption ?? `[${markerOf(found.kind, found.media)}]`;
};

// Every file a message carries, by the id `whatsapp-agent download` takes.
export const attachmentsOf = (message: InboundMessage): ReadonlyArray<{ readonly name: string; readonly id: string; readonly mimeType?: string }> => {
    const found = mediaOf(message);
    if (found === undefined) {
        return [];
    }
    const name = found.media.filename ?? markerOf(found.kind, found.media);
    return [found.media.mime_type === undefined ? { name, id: found.media.id } : { name, id: found.media.id, mimeType: found.media.mime_type }];
};

const isoOf = (seconds: string): string => new Date(Number(seconds) * 1_000).toISOString();

// What a WhatsApp agent message carries beyond the common fields: the agent it was written to, its own id (what a quote
// names), what it quotes, and its files. A type, not an interface, so it reads as the contract's open `extra` record.
type AgentExtra = {
    agentId?: string;
    messageId: string;
    replyTo?: { id: string; author: "you" | "owner"; text?: string };
    attachments?: ReturnType<typeof attachmentsOf>;
};

interface PayloadInput {
    readonly connection: AgentConnection;
    readonly message: InboundMessage;
    readonly name: string;
    readonly history: readonly ListenerHistoryEntry[];
    readonly quoted: (id: string) => string | undefined;
}

// The normalized message the daemon dispatches on.
const payloadOf = ({ connection, message, name, history, quoted }: PayloadInput): ListenerMessage => {
    const extra: AgentExtra = { messageId: message.id };
    const agentId = connection.agentId();
    if (agentId !== undefined) {
        extra.agentId = agentId;
    }
    if (message.context !== undefined) {
        const text = quoted(message.context.id);
        const replyTo: NonNullable<AgentExtra["replyTo"]> = { id: message.context.id, author: message.context.from.startsWith("agent:") ? "you" : "owner" };
        extra.replyTo = text === undefined ? replyTo : { ...replyTo, text };
    }
    const attachments = attachmentsOf(message);
    if (attachments.length > 0) {
        extra.attachments = attachments;
    }
    const payload: ListenerMessage = {
        provider: "whatsapp-agent",
        type: "message",
        id: message.id,
        channelId: connection.slotId,
        author: { id: message.from, name },
        content: contentOf(message),
        timestamp: isoOf(message.timestamp),
        mentioned: true,
        // WhatsApp lets nobody but the agent's owner write to it.
        parameters: [listenerSender("whatsapp-agent", "WhatsApp", { id: message.from, shown: name, trusted: "the owner of this WhatsApp agent" })],
        extra,
    };
    return history.length > 0 ? { ...payload, history: [...history] } : payload;
};

export interface AgentListener {
    readonly onPage: (connection: AgentConnection, page: UpdatesPage) => void;
    // Posts into an agent's chat outside any live turn (the daemon's speak-as-the-agent path, a reply that outlived its
    // stream). `channelId` is the card's id.
    readonly deliver: (channelId: string, text: string) => Promise<void>;
    // Sends through a connection and keeps what it said as the chat's context, for the CLI's `send`.
    readonly say: (connection: AgentConnection, text: string) => Promise<void>;
    readonly stopAll: () => void;
}

export const createAgentListener = (ctx: GatewayCtx, connections: () => ReadonlyMap<string, AgentConnection>): AgentListener => {
    const recent = recentKeys();
    const seen = chatRings<ListenerHistoryEntry>({ perChat: HISTORY_LIMIT, chats: HISTORY_CHATS_MAX });
    const typing = typingHeartbeat({ intervalMs: TYPING_EVERY_MS });
    const words = new Map<string, string>();
    const keepWords = (id: string, text: string): void => {
        words.set(id, text);
        const oldest = words.size > QUOTED_MAX ? words.keys().next().value : undefined;
        if (oldest !== undefined) {
            words.delete(oldest);
        }
    };

    // Our own message, sent and remembered as the chat's context.
    const send = async (connection: AgentConnection, to: string, chunk: string): Promise<void> => {
        const id = await connection.api.sendText(to, toWhatsAppText(tablesToCode(chunk)));
        seen.remember(connection.slotId, { author: { id: connection.agentId() ?? "agent", name: "you" }, content: chunk, timestamp: new Date().toISOString(), self: true });
        keepWords(id, chunk);
    };
    const sendAll = async (connection: AgentConnection, text: string): Promise<void> => {
        const to = connection.creator();
        if (to === undefined) {
            throw new GatewayRefusal(NO_CREATOR);
        }
        await deliverChunked([connection], (each, chunk) => send(each, to, chunk), text, WHATSAPP_AGENT_MAX, () => new GatewayRefusal(NO_CREATOR));
    };

    const onMessage = async (connection: AgentConnection, message: InboundMessage, names: ReadonlyMap<string, string>): Promise<void> => {
        // A reaction is the owner's emoji on a message, not something said to the agent.
        if (message.reaction !== undefined || recent.duplicate(`${connection.slotId}:${message.id}`)) {
            return;
        }
        const name = names.get(message.from) ?? connection.creatorName() ?? "Owner";
        const content = contentOf(message);
        const history = seen.of(connection.slotId);
        seen.remember(connection.slotId, { author: { id: message.from, name }, content, timestamp: isoOf(message.timestamp) });
        keepWords(message.id, content);
        if (Number(message.timestamp) * 1_000 < connection.answersFrom()) {
            ctx.log.info({ capabilityId: connection.slotId, messageId: message.id }, "whatsapp-agent: a message older than the gateway answers is kept as context only");
            return;
        }
        const payload = payloadOf({ connection, message, name, history, quoted: (id) => words.get(id) });
        // Read and "typing…" at once, before the turn spins up, held until the answer lands.
        typing.start(connection.slotId, () => void connection.api.markRead(message.id, true).catch((error: Error) => ctx.log.warn({ err: error }, "whatsapp-agent typing failed")));
        await paintReply(ctx.daemon, payload, {
            surface: { send: (body) => send(connection, message.from, body) },
            maxChars: WHATSAPP_AGENT_MAX,
            place: { channelId: connection.slotId },
            unsent: ctx.unsent,
            onError: (error) => ctx.log.warn({ err: error }, "whatsapp-agent reply send failed"),
            settle: () => typing.stop(connection.slotId),
        });
    };

    return {
        onPage: (connection, page) => {
            if (page.unreadable > 0) {
                ctx.log.warn({ capabilityId: connection.slotId, count: page.unreadable }, "whatsapp-agent: messages in a shape this gateway does not read were skipped");
            }
            for (const message of page.messages) {
                void onMessage(connection, message, page.names).catch((error: Error) => ctx.log.error({ err: error }, "whatsapp-agent message dispatch failed"));
            }
        },
        deliver: async (channelId, text) => {
            const live = connections();
            // The card the conversation lives in; with only one, that one, so a card replaced under a new id still answers.
            const connection = live.get(channelId) ?? (live.size === 1 ? [...live.values()][0] : undefined);
            if (connection === undefined) {
                throw new GatewayRefusal(live.size === 0 ? "No WhatsApp agent is connected." : `No WhatsApp agent card is called ${channelId}.`, live.size === 0 ? "unsent" : undefined);
            }
            await sendAll(connection, text);
        },
        say: sendAll,
        stopAll: typing.stopAll,
    };
};
