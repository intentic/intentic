import { z } from "zod";
import type { ToolKind } from "../../events/requests.js";
import { ActivityStatusSchema } from "../../schemas/activity.js";
import { rawRouteUrl } from "../raw/raw-routes.js";
import { InputParametersSchema } from "./input-parameters.js";

// Wire between the daemon and an extension's realtime-listener gateway (ext-discord, ext-slack, ext-telegram,
// the whatsapp extension, ext-whatsapp-agent, ext-imap, ext-google-workspace, ext-microsoft-365): the six /listeners/:provider
// routes (state, dispatch, failure, status, stop, owe). Shared here so both ends compile against one declaration.

// The path of one of the six listener routes for a provider, built from RAW_ROUTES so the gateway and the daemon
// cannot spell it two ways.
export const listenerRouteUrl = (route: "state" | "dispatch" | "failure" | "status" | "stop" | "owe", provider: string): string =>
    route === "state"
        ? rawRouteUrl("GET /listeners/{provider}/state", { provider })
        : rawRouteUrl(`POST /listeners/{provider}/${route}`, { provider });

// The reconcile feed GET /listeners/<provider>/state answers: the enabled automations listening to this provider and
// the connectors the asking extension contributes, each with its whole config, secrets included, since the gateway
// connects with them. The gateway reads only an automation's id and whether it is on; a connector's config is the
// connector's own shape, which the connector reads itself.
export const ListenerStateSchema = z.object({
    automations: z.array(z.object({ id: z.string(), enabled: z.boolean() })),
    connectors: z.array(z.object({ id: z.string(), config: z.record(z.string(), z.unknown()) })),
});
export type ListenerState = z.infer<typeof ListenerStateSchema>;

// One prior message a gateway hands over with a mention, oldest first; `self` marks one of our own bots' posts, so the
// model recognizes its earlier replies.
export const ListenerHistoryEntrySchema = z.object({
    author: z.object({ id: z.string(), name: z.string() }),
    content: z.string(),
    timestamp: z.string(),
    self: z.boolean().optional(),
});
export type ListenerHistoryEntry = z.infer<typeof ListenerHistoryEntrySchema>;

// One normalized inbound event: the JSON body a realtime source POSTs to /listeners/<provider>/dispatch. A zod schema
// since it's parsed from untrusted gateway input; `provider` and `type` are open strings, not a core enum.
export const ListenerMessageSchema = z.object({
    provider: z.string().min(1),
    type: z.string().min(1),
    id: z.string(),
    // The room the message was posted in, as an automation's channel filter names it: for a message inside a thread,
    // the channel the thread hangs off.
    channelId: z.string(),
    // (2026-12-22) What else a saved channel filter may name that same room by, on a source whose rooms can be found under
    // another name later: a contact's id, its key, and the addresses it had before it moved. Matched, never shown to a model.
    channelAliases: z.array(z.string()).optional(),
    // The thread inside that channel the message belongs to, by the provider's own id: a Discord thread's channel id (a
    // thread started from a message carries that message's id, so a mention names the thread its answer will open), a
    // Slack thread's root ts. One conversation per thread, and where the reply goes. Absent, the channel is the
    // conversation.
    thread: z.string().min(1).optional(),
    // `id` is what the service vouches for and what sender rules match; `name` is display only. `groups` are the
    // service's own group ids on this sender (Discord role ids), absent on a source without them. `aliases` are other ids
    // the source vouches are this very sender, which a sender rule may name as well, as `channelAliases` are for the room.
    author: z.object({ id: z.string(), name: z.string(), groups: z.array(z.string()).optional(), aliases: z.array(z.string()).optional() }),
    content: z.string(),
    // The message is addressed to us, by each provider's own rule: an @mention of or reply to one of our bots, a direct
    // message, a Slack thread we already answered in, or mail whose To line holds the connected address. Voice events
    // never set it.
    mentioned: z.boolean().optional(),
    // CI pipeline event: the ref it ran on. Top-level, not in `extra`, since the dispatcher matches triggers on it.
    branch: z.string().optional(),
    // Prior channel messages fetched when tagged; top-level so it reaches the model but skips the activity feed.
    history: z.array(ListenerHistoryEntrySchema).optional(),
    timestamp: z.string(),
    // (2026-11-26) Only the automation with this id hears it (still held to its own filters, sender rules and the
    // owner's floor): a source with one automation per door (an intake) names the one the message came through, so
    // another listening to everything is not woken too. Absent, every automation whose filters admit it.
    automationId: z.string().min(1).optional(),
    // (2026-12-24) What it came in as, compared with the sandbox's blocks before any agent starts on it
    // (protocol/doors/input-parameters.ts). Absent, the daemon reads `author.id` as the sender where the listener's
    // manifest declares `sender`, which promises the service vouches for that id; a source whose author is anything else
    // (a website, a host, an address nobody verified) says here what it does know. Never shown to a model.
    parameters: InputParametersSchema.optional(),
    // Others whose words it carries beside its sender's, a thread's commenters: an agent may flag them too, and a blocked
    // one's words are left out of what the source hands over.
    others: InputParametersSchema.optional(),
    // The thing it is about where that outlives the message (an issue, a pull request), and its page: two messages about
    // one item count once.
    item: z.object({ id: z.string().min(1), url: z.string().optional() }).optional(),
    // Provider-specific fields, for example:
    // - discord message: guildId, attachments
    // - slack message: threadTs, teamId, attachments
    // - telegram message: chatType, messageId, chatTitle, messageThreadId, attachments
    // - whatsapp message: chatType, chatName, replyTo, attachments
    // - whatsapp-agent message: agentId, messageId, replyTo, attachments
    // - voice_utterance: path
    // - voice_transcript: path, participants, durationSeconds
    extra: z.record(z.string(), z.unknown()).optional(),
});
export type ListenerMessage = z.infer<typeof ListenerMessageSchema>;

// What `?answer=person` answers: whether the automation takes the message, by its rules and the sandbox's blocks.
export const ListenerHeardSchema = z.object({ heard: z.boolean() });
export type ListenerHeard = z.infer<typeof ListenerHeardSchema>;

/** The id one conversation of a source that keeps its own goes by on the Contacts page, and in the daemon's notices of it. */
export const listenerChatId = (provider: string, automationId: string, channelId: string): string => `${provider}:${automationId}:${channelId}`;

// The turn a message started or continued: the conversation it runs in, and where a person opens it in the app.
export interface ListenerTurnOpened {
    readonly conversationId: string;
    readonly link?: string;
}

// A wake held for a person: which one, the conversation it will run in, and where a person opens that in the app.
export interface ListenerHeldWake {
    readonly id: string;
    readonly conversationId?: string;
    readonly link?: string;
}

// One piece of the agent's work as a status line shows it: what kind of work, on what, and how it went. Never the
// call's output. `delegate` is a subagent the turn started, its target the task it was given.
export interface ListenerStep {
    readonly id: string;
    readonly tool: string;
    readonly kind: ToolKind | "delegate";
    readonly target?: string;
    readonly status: "running" | "done" | "failed";
}

// One item of the agent's own checklist, replaced whole each time the agent rewrites it.
export interface ListenerPlanItem {
    readonly text: string;
    readonly status: "pending" | "in_progress" | "completed";
}

// One ndjson frame of a /listeners/<provider>/dispatch?stream=1 response, per matched automation: the reply's text, the
// turn's progress, or how the message was taken. A type, not a schema, since only the daemon produces these; every field
// but `automationId` is optional, so a gateway older than one of them reads the rest.
export interface ListenerDispatchFrame {
    readonly automationId: string;
    // The reply's text as the model writes it, the turn's own words only (a subagent's stay in the conversation).
    readonly delta?: string;
    // The turn's failure, forwarded verbatim since a gateway delivers it into the owner's own channel.
    readonly failed?: string;
    // A turn began for this message; sent once, before any of its work.
    readonly opened?: ListenerTurnOpened;
    // A tool call starting or settling, keyed by `id`: a later frame with the same id replaces the earlier one.
    readonly step?: ListenerStep;
    // The agent's checklist as it now stands.
    readonly plan?: readonly ListenerPlanItem[];
    // The wake waits for a person's approval before anything runs; the sentence to say where the message came from.
    readonly held?: string;
    // (2026-11-26) Beside `held`: the held wake's id, and the conversation it runs in once a person lets it, so the
    // sender can link it now (a later message on its thread continues that conversation too).
    readonly heldWake?: ListenerHeldWake;
    // The wake waits for other turns of this automation to finish first; the sentence to say why.
    readonly queued?: string;
    // The message went into the turn already running in its thread instead of starting one; that turn answers it.
    readonly steered?: boolean;
    readonly end?: boolean;
}

// The body the daemon POSTs to a gateway's loopback /deliver: a message to post outside any live turn, into a channel by
// the provider's own id, and into the thread inside it the conversation lives in, when it lives in one. `id` names the
// reply in the daemon's outbox (listener-outbox.ts), the same on every retry: a gateway declaring DELIVER_ID_FEATURE
// posts one id once and answers a repeat with what the first post answered. Added 2026-11-24, optional: an older
// daemon sends none, and an older gateway drops it.
export const ListenerDeliverSchema = z.object({
    channelId: z.string().min(1),
    text: z.string().min(1),
    thread: z.string().min(1).optional(),
    id: z.string().min(1).max(200).optional(),
});

// The header a gateway's POST /listeners/<provider>/dispatch names the message by, the same on every retry of it: the
// daemon admits one key once, and answers a repeat as it answered the first. A 200 from /dispatch (a stream's status
// included, since its headers wait for the admission) means the message is in the daemon's durable inbox, or matched
// nothing. `?answer=channel` on a plain dispatch gives each matched turn the channel-answer sink a held wake's answer
// takes: a message whose live stream died with the gateway is answered in its thread. An older daemon ignores both.
export const LISTENER_DISPATCH_KEY_HEADER = "idempotency-key";

// What a gateway's status snapshot can declare it does, so a daemon newer than the gateway knows what it may rely on.
// `deliver-id`: /deliver posts a given `id` once, so a retry after an answer that never came cannot post it twice.
export const DELIVER_ID_FEATURE = "deliver-id";
export type ListenerDeliver = z.infer<typeof ListenerDeliverSchema>;

// The body of POST /listeners/<provider>/owe: messages of a live answer the channel could not take, handed to the daemon's
// outbox (listener-outbox.ts) to come back through /deliver, each under its own `id`, in this order. A 200 means they are on
// disk; an id kept already is not kept twice. Added 2026-12-29: an older daemon answers 404, and an older gateway never asks.
export const ListenerOwedSchema = z.object({
    channelId: z.string().min(1),
    thread: z.string().min(1).optional(),
    replies: z.array(z.object({ id: z.string().min(1).max(200), text: z.string().min(1) })).min(1),
});
export type ListenerOwed = z.infer<typeof ListenerOwedSchema>;

// The body of POST /listeners/<provider>/stop: which conversation's running turn to stop, and who in the channel asked,
// as the gateway vouches for them. The daemon lets them only if the automation's sender rules would let them talk to it
// without a person's approval.
export const ListenerStopSchema = z.object({
    conversationId: z.string().min(1),
    author: z.object({ id: z.string(), name: z.string(), groups: z.array(z.string()).optional() }),
});
export type ListenerStop = z.infer<typeof ListenerStopSchema>;

// What the stop route answers: whether a turn was stopped, and the sentence to show the person when it was not.
export interface ListenerStopAnswer {
    readonly stopped: boolean;
    readonly reason?: string;
}

// Where a device-linking ceremony stands (whatsapp), reported per status tick; every state here means not yet paired.
// `since` stamps the current code's age, since WhatsApp reissues a fresh one on each reopen.
export const ListenerPairingSchema = z.object({
    // waiting: socket up, no code yet (or the last one died with its socket)
    // code: `code` is live, type it on the phone
    // failed: `detail` says what WhatsApp refused
    state: z.enum(["waiting", "code", "failed"]),
    code: z.string().optional(),
    detail: z.string().optional(),
    since: z.number().optional(),
});
export type ListenerPairing = z.infer<typeof ListenerPairingSchema>;

// Push-based status: a gateway POSTs its connection/voice snapshot to /listeners/<provider>/status, since the daemon
// holds no provider connection to probe itself. Extends ActivityStatus with each unpaired capability's pairing ceremony
// by id.
export const ListenerStatusSchema = ActivityStatusSchema.extend({
    pairing: z.record(z.string(), ListenerPairingSchema).optional(),
    // What this gateway build does beyond the routes every gateway serves (DELIVER_ID_FEATURE); absent from an older one.
    features: z.array(z.string()).optional(),
});
export type ListenerStatus = z.infer<typeof ListenerStatusSchema>;

// A connection's place in the reconcile lifecycle: `idle` is up but intentionally holding nothing (no enabled
// automation), `pairing` is up but waiting on an uncompleted credential ceremony; the rest are the connect loop.
export type ListenerGatewayPhase = "idle" | "ready" | "pairing" | "connecting" | "disconnected";
