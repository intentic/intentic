import type { WebchatConfig } from "@intentic/sandbox-contract/schemas/automations";
import { z } from "zod";
import { VISITOR_TEXT_MAX, type VisitorFile, type VisitorMessage, VisitorMessageSchema } from "../../wire.js";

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
    // Up by one with each change to a message already filed (new words, a reaction, a file let go), which that message then
    // carries: how a page that has the message hears of it.
    rev: z.number().int().min(0).default(0),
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

/** What a message says, before it is filed. */
export type Said = Pick<VisitorMessage, `from` | `text` | `by` | `files` | `answers` | `nonce`>;

// SAFETY: the same facts with the undefined ones left out, which every field of T being optional allows.
const defined = <T extends object>(facts: T): T => Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)) as T;

/** The thread with one more message in it, at `now`. */
export const said = (thread: VisitorThread, { from, text, by, files, answers, nonce }: Said, now: number): VisitorThread => {
    const seq = thread.nextSeq;
    const message: VisitorMessage = {
        seq,
        at: now,
        from,
        text: text.slice(0, VISITOR_TEXT_MAX),
        // An answer to nothing here says it answers nothing.
        ...defined({ by, nonce, files: files?.length === 0 ? undefined : files, answers: thread.messages.some((each) => each.seq === answers) ? answers : undefined }),
    };
    const { failed: _over, ...rest } = thread;
    return { ...rest, nextSeq: seq + 1, lastAt: now, messages: [...thread.messages, message].slice(-MESSAGES_MAX) };
};

/** What is known of who writes, apart from what they wrote. */
export type VisitorFacts = Pick<VisitorThread, `name` | `displayName` | `verified` | `member` | `network` | `site` | `keyHash`>;

/** The thread with one of its messages changed; as it was when the message is not there or `change` leaves it alone. */
const changed = (thread: VisitorThread, seq: number, change: (message: VisitorMessage) => VisitorMessage | undefined): VisitorThread | undefined => {
    const found = thread.messages.find((message) => message.seq === seq);
    const next = found === undefined ? undefined : change(found);
    if (next === undefined) {
        return undefined;
    }
    const rev = thread.rev + 1;
    return { ...thread, rev, messages: thread.messages.map((message) => (message === found ? { ...next, rev } : message)) };
};

/** One side's reaction left on a message, or taken back. */
export const reacted = (thread: VisitorThread, side: `visitor` | `team`, { seq, emoji, on }: { readonly seq: number; readonly emoji: string; readonly on: boolean }): VisitorThread | undefined =>
    changed(thread, seq, (message) => {
        const worn = message.reactions?.[side] ?? [];
        if (worn.includes(emoji) === on) {
            return undefined;
        }
        return { ...message, reactions: { ...message.reactions, [side]: on ? [...worn, emoji] : worn.filter((each) => each !== emoji) } };
    });

/** Whether the visitor may still reword this message: until somebody has answered it, or the agent has it. */
const isOpen = (thread: VisitorThread, seq: number): boolean => thread.answering !== true && unanswered(thread).some((message) => message.seq === seq) && (thread.toldSeq < seq || thread.failed === true);

/** A message given new words by whoever wrote it. */
export const reworded = (thread: VisitorThread, from: `visitor` | `person`, { seq, text }: { readonly seq: number; readonly text: string }, now: number): VisitorThread | undefined =>
    from === `visitor` && !isOpen(thread, seq)
        ? undefined
        : changed(thread, seq, (message) => (message.from !== from || message.text === text ? undefined : { ...message, text: text.slice(0, VISITOR_TEXT_MAX), edited: now }));

/** A file whose bytes were let go, said on the message that carries it. */
export const fileGone = (thread: VisitorThread, seq: number, id: string): VisitorThread | undefined =>
    changed(thread, seq, (message) => ({ ...message, files: message.files?.map((file) => (file.id === id ? { ...file, gone: true as const } : file)) }));

/** The files a thread keeps, each with the message it came on. */
export const filesOf = (thread: Pick<VisitorThread, `messages`>): readonly { readonly seq: number; readonly at: number; readonly file: VisitorFile }[] =>
    thread.messages.flatMap(({ seq, at, files = [] }) => files.filter((file) => file.gone !== true).map((file) => ({ seq, at, file })));

/** A message as one line of text: its words, and the names of what came with them. */
export const asText = ({ text, files = [] }: Pick<VisitorMessage, `text` | `files`>): string => {
    const names = files.map((file) => file.name).join(`, `);
    return names === `` ? text : text === `` ? `[${names}]` : `${text}\n[${names}]`;
};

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
    rev: 0,
    messages: [],
    toldSeq: 0,
    readSeq: 0,
    owedSeq: 0,
});

/** The visitor's message filed. One written after the thread's time starts the next conversation in it, nobody's yet. */
export const visitorSaid = (thread: VisitorThread, live: boolean, facts: VisitorFacts, message: Omit<Said, `from` | `by`>, now: number): VisitorThread => {
    const { holder, dueAt, conversationId, ...rest } = thread;
    const base: VisitorThread = live
        ? { ...rest, ...defined({ holder, dueAt, conversationId }) }
        : { ...rest, generation: thread.counted === 0 ? thread.generation : thread.generation + 1, counted: 0, toldSeq: 0 };
    return { ...said({ ...base, ...defined(facts) }, { ...message, from: `visitor` }, now), spokeAt: now, counted: base.counted + 1 };
};

/** What the agent is handed: the visitor's unanswered messages, and what was said before that it has not heard. */
export interface ToTell {
    readonly asked: readonly VisitorMessage[];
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
        told: { asked, recap: unheard.slice(0, unheard.length - asked.length).slice(-RECAP_MAX) },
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
