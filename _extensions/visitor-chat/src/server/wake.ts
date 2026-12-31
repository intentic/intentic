import { randomUUID } from "node:crypto";
import { callerNetwork, chatVisitor, type InputParameter, mailSender } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import type { ListenerHistoryEntry, ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { z } from "zod";
import type { VisitorMessage } from "../wire.js";
import { WEBCHAT_PROVIDER } from "./chats.js";
import type { VisitorIdentity } from "./identity.js";
import { asText } from "./visitors/thread.js";
import type { NoticeCode } from "../widget-wire.js";

// WAKING THE CHAT'S AGENT ON A VISITOR'S MESSAGE (2026-11-26): through this extension's own listener source, as any chat
// extension's gateway wakes its automations, so the sandbox's scheduler decides, not this backend. The daemon's listener
// door (POST /listeners/webchat/dispatch, reached by the extension that owns the `webchat` listener and no other) runs the
// message through the automation's filters, the owner's admission floor for a website visitor (the listener declares
// `strangers: "visitor"`), the chat's own approval, the day's wake ceiling, held wakes and the fire journal. The message
// names its chat (`automationId`), so it wakes that one alone.
//
// One sandbox conversation per thread generation (threads.ts): `channelId` is the widget's conversation id, which a
// trigger's channel filter names, and `thread` is the chat and the generation, which is also how a late reply that comes
// back through the gateway (`/deliver`) finds the visitor's outbox. The answer is streamed back as ndjson frames, read to
// their end here and passed on to the visitor as the widget's SSE events for as long as they listen (answering.ts).

// The SSE events the widget reads (the contract's `embed` WEBCHAT_EVENT, which an extension may not import).
export const WEBCHAT_EVENT = { seq: `seq`, delta: `delta`, pending: `pending`, error: `error`, done: `done` } as const;

// One sentence for every failure: the real reasons are the owner's own facts, recorded on the run, not the visitor's.
const VISITOR_FAILURE = `Sorry: I couldn't answer that just now. Please try again in a moment.`;
// What a visitor is told whose message waits: for the owner to let the agent answer it, for a person's own answer, or for
// whichever comes first.
const PENDING_NOTICE = {
    approval: `Thanks, your request was received and a human will review it shortly.`,
    person: `Thanks! A person will answer you here.`,
    either: `Thanks! We'll answer you here shortly.`,
} as const;
/** A notice as this widget reads it: its code where the widget has words of its own for one, else the sentence. */
export const noticeTo = (code: NoticeCode, speaks: 2 | undefined): string => (speaks === 2 ? code : code === `failed` ? VISITOR_FAILURE : PENDING_NOTICE[code]);

/** The listener message's `thread` for a chat's generation, and back. */
const threadOf = (automationId: string, generation: number): string => `${automationId}.${generation}`;
export const automationOfThread = (thread: string | undefined): string | undefined => {
    const dot = thread?.lastIndexOf(`.`) ?? -1;
    return thread === undefined || dot <= 0 ? undefined : thread.slice(0, dot);
};

/** A file of the visitor's as the agent is told of it: where it is kept, and for one of text how it reads. */
export interface AttachedFile {
    readonly name: string;
    readonly type: string;
    readonly size: number;
    readonly path: string;
    readonly text?: string;
}

export interface Wake {
    readonly automationId: string;
    readonly conversationId: string;
    readonly generation: number;
    readonly visitor: VisitorIdentity;
    // The network they came from, as the door's keyed hash.
    readonly network?: string | undefined;
    readonly content: string;
    // What was said before it that the agent has not heard (visitors/thread.ts `tell`).
    readonly recap?: readonly VisitorMessage[] | undefined;
    readonly attachments?: readonly AttachedFile[] | undefined;
    // The message theirs answers, when they picked one.
    readonly replyTo?: Pick<VisitorMessage, `from` | `text`> | undefined;
    readonly now: number;
}

// What was said before the message and this agent has not heard, as the listener's history: the visitor's turns under their
// name, its own as its own, and a person's as one of the owner's people, never by name: the agent may repeat what it reads.
const historyOf = (recap: readonly VisitorMessage[], visitor: string): ListenerHistoryEntry[] => {
    const names = { agent: `agent`, person: `a person from the team`, visitor } satisfies Record<VisitorMessage[`from`], string>;
    return recap.map(({ from, at, ...message }) => ({
        author: { id: from, name: names[from] },
        content: asText(message),
        timestamp: new Date(at).toISOString(),
        self: from === `agent` ? true : undefined,
    }));
};

// What the message came in as, for the sandbox's blocks: the address Google signed, this browser's thread, its network. A
// typed name is nobody.
const cameInAs = ({ visitor, conversationId, network }: Wake): InputParameter[] => {
    const trusted = visitor.member === true ? `a member of this sandbox` : undefined;
    const signed = visitor.verified === undefined ? [] : mailSender({ address: visitor.verified.email, name: visitor.verified.name, verified: true });
    return [
        ...signed.map((parameter) => (trusted === undefined || parameter.size !== `one` ? parameter : { ...parameter, trusted })),
        chatVisitor({ id: conversationId, shown: visitor.author, trusted }),
        ...(network === undefined ? [] : [callerNetwork(network)]),
    ];
};

// The message's `extra`: the visitor's identity in fields of its own, the agent's prompt naming each, and what came with it.
interface VisitorClaims {
    attachments?: readonly AttachedFile[];
    replyTo?: NonNullable<Wake[`replyTo`]>;
    verified?: NonNullable<VisitorIdentity[`verified`]>;
    unverifiedDisplayName?: string;
    member?: true;
}

/** The listener message one visitor's message is dispatched as. */
export const listenerMessageOf = (wake: Wake): ListenerMessage => {
    const at = new Date(wake.now).toISOString();
    const { visitor } = wake;
    // What is known of who is writing, apart from what they wrote: only `verified` is signature-backed, so a visitor
    // cannot promote themselves by typing it.
    const extra: VisitorClaims = {};
    if (visitor.verified !== undefined) {
        extra.verified = visitor.verified;
    }
    if (visitor.displayName !== undefined) {
        extra.unverifiedDisplayName = visitor.displayName;
    }
    if (visitor.member === true) {
        extra.member = true;
    }
    if (wake.attachments !== undefined && wake.attachments.length > 0) {
        extra.attachments = wake.attachments;
    }
    if (wake.replyTo !== undefined) {
        extra.replyTo = wake.replyTo;
    }
    const message: ListenerMessage = {
        provider: WEBCHAT_PROVIDER,
        type: `message`,
        id: randomUUID(),
        channelId: wake.conversationId,
        thread: threadOf(wake.automationId, wake.generation),
        automationId: wake.automationId,
        // The browser's thread is who is writing, as far as anyone vouches: per-sender limits count it, never a name.
        author: { id: wake.conversationId, name: visitor.author },
        content: wake.content,
        timestamp: at,
        parameters: cameInAs(wake),
    };
    if (wake.recap !== undefined && wake.recap.length > 0) {
        message.history = historyOf(wake.recap, visitor.author);
    }
    if (Object.keys(extra).length > 0) {
        message.extra = { ...extra };
    }
    return message;
};

// The frames this backend reads, every field optional so a daemon newer or older than this build still reads.
const FrameSchema = z
    .object({
        automationId: z.string().optional(),
        opened: z.object({ conversationId: z.string() }).loose().optional(),
        delta: z.string().optional(),
        failed: z.string().optional(),
        held: z.string().optional(),
        steered: z.boolean().optional(),
        end: z.boolean().optional(),
    })
    .loose();
type Frame = z.infer<typeof FrameSchema>;

const frameOf = (line: string): Frame | undefined => {
    try {
        return FrameSchema.safeParse(JSON.parse(line)).data;
    } catch {
        // a line that is not a frame carries nothing for the visitor
        return undefined;
    }
};

// One SSE event; a multi-line text is one `data:` line per line, which the widget's parser joins again.
export const sseEvent = (event: (typeof WEBCHAT_EVENT)[keyof typeof WEBCHAT_EVENT], data: string): string =>
    `event: ${event}\n${data.split(`\n`).map((line) => `data: ${line}`).join(`\n`)}\n\n`;

/** How the agent's turn on a visitor's message went, heard as it goes. */
export interface AnswerSink {
    readonly delta?: (text: string) => void;
    /** The turn began, in this conversation of the sandbox's. */
    readonly opened?: (conversationId: string) => void;
}

/** What it came to: its whole answer, whether it failed, and whether it waits for the owner's approval first. */
export interface AnswerEnd {
    readonly text: string;
    readonly failed: boolean;
    readonly held: boolean;
    /** It went into the turn already answering this thread, whose own stream carries the answer. */
    readonly steered: boolean;
}

/**
 * The daemon's streamed dispatch answer (ndjson frames for this chat) read to its end, whoever is still listening: the
 * visitor leaving the page lets their own stream go, never this one, so the answer they left is there when they are back.
 * A stream that closes without its turn ending is a failure, and so is a turn that ended having said nothing.
 */
export const readAnswer = async (dispatched: Response, automationId: string, sink: AnswerSink): Promise<AnswerEnd> => {
    const reader = dispatched.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = ``;
    let text = ``;
    const seen = { failed: false, held: false, steered: false };
    const ended = (over: boolean): AnswerEnd => ({ text, ...seen, failed: seen.failed || !over || (text === `` && !seen.held && !seen.steered) });
    for (;;) {
        // a dispatch stream cut mid-turn reads as one that closed, which is a failure below
        const chunk = await reader?.read().catch(() => undefined);
        if (chunk === undefined || chunk.done) {
            return ended(false);
        }
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split(`\n`);
        buffer = lines.pop() ?? ``;
        for (const frame of lines.map(frameOf)) {
            if (frame === undefined || frame.automationId !== automationId) {
                continue;
            }
            if (frame.opened !== undefined) {
                sink.opened?.(frame.opened.conversationId);
            }
            if (frame.delta !== undefined && frame.delta !== ``) {
                text += frame.delta;
                sink.delta?.(frame.delta);
            }
            seen.failed ||= frame.failed !== undefined;
            seen.held ||= frame.held !== undefined;
            seen.steered ||= frame.steered === true;
            if (frame.end === true) {
                // the turn is over and said so; a dispatch stream that will not cancel holds nothing
                await reader?.cancel().catch(() => undefined);
                return ended(true);
            }
        }
    }
};
