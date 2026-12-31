import type { WebchatConfig } from "@intentic/sandbox-contract/schemas/automations";
import { z } from "zod";
import { VISITOR_TEXT_MAX, type VisitorMessage, VisitorMessageSchema } from "../../wire.js";

/* ONE VISITOR'S CONVERSATION, as this backend keeps it (2026-12-31), and the rules for who answers it. Every message is here
   whichever side wrote it and whether or not an agent ever started: a reloaded page draws it from here, a person reads and
   answers it from here on the Contacts page, and an agent that starts late, or after a person has written, is told what it
   missed from here. Until then the widget held the transcript in its page's memory and sent it along, so a reload lost it, a
   browser could write the agent's side of it, and a message nobody ran an agent on was nowhere at all. */

// How long a quiet conversation is the same one to the agent when the chat names no time of its own; past it the next
// message starts afresh, told what was said before.
const TTL_DEFAULT_MS = 24 * 60 * 60 * 1000;
// The longest it is, whatever the chat says: the daemon's listener lets a thread's session go after a week of quiet.
const TTL_MAX_MS = 7 * 24 * 60 * 60 * 1000;
// Newest kept of one conversation.
const MESSAGES_MAX = 200;
// How much of what the agent has not heard is handed to it beside the message it answers.
const RECAP_MAX = 20;

export const VisitorThreadSchema = z.object({
    chat: z.string(),
    conversation: z.string(),
    // SHA-256 of the browser's secret for it: the first one it was written with (schemas/automations.ts `key`).
    keyHash: z.string().optional(),
    startedAt: z.number(),
    // The visitor's last message, which is what its time to live is measured from.
    spokeAt: z.number(),
    lastAt: z.number(),
    // Each is one conversation in the sandbox (the listener message's `thread`), with its own count and bot check.
    generation: z.number().int().min(0),
    counted: z.number().int().min(0),
    // Per thread, strictly increasing, never reused after a trim.
    nextSeq: z.number().int().min(1),
    messages: z.array(VisitorMessageSchema),
    name: z.string().optional(),
    displayName: z.string().optional(),
    verified: z.object({ email: z.string(), name: z.string().optional() }).optional(),
    member: z.literal(true).optional(),
    network: z.string().optional(),
    site: z.string().optional(),
    // Who this conversation was given to, over what its chat says: a person who wrote in it or took it, or the agent, handed
    // it or come to it on its own.
    holder: z.enum([`person`, `agent`]).optional(),
    // When the agent answers unless somebody has.
    dueAt: z.number().optional(),
    // The last message the agent has heard or said.
    toldSeq: z.number(),
    // The last one a person has read on the Contacts page.
    readSeq: z.number(),
    // The last of the gateway's outbox taken in (outbox.ts).
    owedSeq: z.number(),
    // The agent has a message of theirs and has not answered it yet.
    answering: z.literal(true).optional(),
    failed: z.literal(true).optional(),
    conversationId: z.string().optional(),
});
export type VisitorThread = z.infer<typeof VisitorThreadSchema>;

/** How long a quiet thread of this chat keeps its conversation. */
const ttlOf = (config: WebchatConfig): number => Math.min((config.sessionTtlMinutes ?? 0) * 60_000 || TTL_DEFAULT_MS, TTL_MAX_MS);

export const isLive = (thread: Pick<VisitorThread, `spokeAt`> | undefined, config: WebchatConfig, now: number): boolean =>
    thread !== undefined && now - thread.spokeAt <= ttlOf(config);

/** Who answers this thread's next message: whoever was given it, while it lasts, else whom its chat says. */
export const answererOf = (thread: Pick<VisitorThread, `holder`> | undefined, config: WebchatConfig): `agent` | `person` => thread?.holder ?? config.answeredBy ?? `agent`;

/** What the visitor wrote since anybody last answered. */
export const unanswered = (thread: Pick<VisitorThread, `messages`>): readonly VisitorMessage[] => {
    const answered = thread.messages.findLastIndex((message) => message.from !== `visitor`);
    return thread.messages.slice(answered + 1);
};

/** Whether their last message waits on a person: the chat or this thread is a person's, or the agent was to answer and failed. */
export const waitsOnPerson = (thread: VisitorThread, config: WebchatConfig): boolean =>
    thread.answering !== true && unanswered(thread).length > 0 && (answererOf(thread, config) === `person` || thread.failed === true);

type Said = Pick<VisitorMessage, `from` | `text`> & { readonly by?: string | undefined };

/** The thread with one more message in it, at `now`. */
export const said = (thread: VisitorThread, { from, text, by }: Said, now: number): VisitorThread => {
    const seq = thread.nextSeq;
    const message: VisitorMessage = { seq, at: now, from, text: text.slice(0, VISITOR_TEXT_MAX), by };
    const { failed: _over, ...rest } = thread;
    return { ...rest, nextSeq: seq + 1, lastAt: now, messages: [...thread.messages, message].slice(-MESSAGES_MAX) };
};

/** What is known of who writes, apart from what they wrote. */
export type VisitorFacts = Pick<VisitorThread, `name` | `displayName` | `verified` | `member` | `network` | `site` | `keyHash`>;

// SAFETY: the same facts with the undefined ones left out, which every field of T being optional allows.
const defined = <T extends Partial<VisitorThread>>(facts: T): T => Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)) as T;

/** A thread nobody has written in yet. `owed`: what the gateway's outbox held for it from before threads were kept here. */
export const newThread = (chat: string, conversation: string, now: number, generation = 0): VisitorThread => ({
    chat,
    conversation,
    startedAt: now,
    spokeAt: now,
    lastAt: now,
    generation,
    counted: 0,
    nextSeq: 1,
    messages: [],
    toldSeq: 0,
    readSeq: 0,
    owedSeq: 0,
});

/** The visitor's message filed. One written after the thread's time starts the next conversation in it, nobody's yet. */
export const visitorSaid = (thread: VisitorThread, live: boolean, facts: VisitorFacts, text: string, now: number): VisitorThread => {
    const { holder, dueAt, conversationId, ...rest } = thread;
    const base: VisitorThread = live
        ? { ...rest, ...defined({ holder, dueAt, conversationId }) }
        : { ...rest, generation: thread.counted === 0 ? thread.generation : thread.generation + 1, counted: 0, toldSeq: 0 };
    return { ...said({ ...base, ...defined(facts) }, { from: `visitor`, text }, now), spokeAt: now, counted: base.counted + 1 };
};

/** What the agent is handed: the visitor's unanswered words as one message, and what was said before that it has not heard. */
export interface ToTell {
    readonly content: string;
    readonly recap: readonly VisitorMessage[];
}

/** The thread with the agent told all of it, and what it is told; undefined when nothing of the visitor's waits for it. */
export const tell = (thread: VisitorThread): { readonly thread: VisitorThread; readonly told: ToTell } | undefined => {
    const unheard = thread.messages.filter((message) => message.seq > thread.toldSeq);
    const asked = unanswered({ messages: unheard });
    if (asked.length === 0) {
        return undefined;
    }
    const { dueAt: _started, failed: _again, ...rest } = thread;
    return {
        thread: { ...rest, toldSeq: thread.nextSeq - 1, answering: true },
        told: { content: asked.map((message) => message.text).join(`\n\n`), recap: unheard.slice(0, unheard.length - asked.length).slice(-RECAP_MAX) },
    };
};

/** The thread as the agent's turn leaves it: its answer filed, if it said anything, or that it failed. */
export const agentDone = (thread: VisitorThread, answer: string, failed: boolean, now: number): VisitorThread => {
    const { answering: _over, ...rest } = thread;
    const text = answer.trim();
    // A person who took the chat meanwhile answers it: the agent stopping is no failure then.
    const failure = failed && thread.holder !== `person` ? { failed: true as const } : {};
    if (text === ``) {
        // Handed the chat again, or the visitor's next message, it is told once more what it never answered.
        const [first] = unanswered(rest);
        return { ...rest, ...failure, toldSeq: failed && first !== undefined ? Math.min(rest.toldSeq, first.seq - 1) : rest.toldSeq };
    }
    const filed = said(rest, { from: `agent`, text }, now);
    // It has heard its own answer, and nothing written while it wrote.
    return { ...filed, ...failure, toldSeq: thread.toldSeq === thread.nextSeq - 1 ? thread.nextSeq : filed.toldSeq };
};
