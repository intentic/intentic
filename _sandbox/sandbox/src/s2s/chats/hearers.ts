import type { S2sChatsGrant, S2sFollow, S2sHeardByWhy } from "@intentic/sandbox-contract/schemas/s2s";
import { opt } from "../../opt.js";
import type { StoredMessage } from "../messages/threads-store.js";

// WHICH CHATS HERE A CONTACT'S MESSAGE IS SAID INTO (2026-12-31): the chat it names, else the chat it answers, and every chat
// that follows its contact or its thread. Each once, for the first reason that holds. Pure.

export interface Hearer {
    readonly chat: string;
    readonly why: S2sHeardByWhy;
    // For one that follows: what it is to do with a message, and whether it follows the whole contact.
    readonly follow?: Pick<S2sFollow, "ask" | "thread"> | undefined;
}

type Told = Pick<StoredMessage, "replyTo" | "task" | "toChat">;
type Before = Pick<StoredMessage, "id" | "direction" | "by" | "kind">;

/**
 * The chat a message answers: whoever sent the message it replies to, else whoever wrote last from here in its thread. A
 * reply naming a message of the contact's own says nothing of whom it answers (on 2026-12-30 two of three replies to
 * shinobi-society named this sandbox's earlier message to itself), so the thread does. Undefined where a person wrote it:
 * the answer is theirs to read, and no agent's.
 */
export const answeredChat = (message: Told, thread: readonly Before[]): string | undefined => {
    // Every one of them, wherever its own clock puts it beside the message: it was filed before the message came.
    const sent = thread.filter((held) => held.direction === "out" && held.kind === "message");
    const answered = sent.find((held) => held.id === message.replyTo) ?? sent.at(-1);
    return answered?.by?.kind === "conversation" ? answered.by.id : undefined;
};

export interface HeardIn {
    readonly thread: { readonly id: string; readonly messages: readonly Before[] };
    readonly contact: string;
    readonly grant: S2sChatsGrant;
    readonly follows: readonly S2sFollow[];
}

export const hearersOf = (message: Told, { thread, contact, grant, follows }: HeardIn): readonly Hearer[] => {
    if (grant === "off") {
        return [];
    }
    // A task's files are told to the chat that handed the task over with its report (links/contact-children.ts heardFiles).
    const chat = message.toChat ?? (message.task === undefined ? answeredChat(message, thread.messages) : undefined);
    const first: Hearer[] = chat === undefined ? [] : [{ chat, why: message.toChat === undefined ? "answers" : "named" }];
    const following = follows
        .filter((follow) => follow.contact === contact && (follow.thread === undefined || follow.thread === thread.id))
        // One that follows both hears the thread's: what was asked of it there is the closer word.
        .toSorted((a, b) => Number(a.thread === undefined) - Number(b.thread === undefined))
        .map((follow): Hearer => ({ chat: follow.chat, why: "follows", follow: { ...opt("ask", follow.ask), ...opt("thread", follow.thread) } }));
    const heard = new Map<string, Hearer>();
    for (const hearer of [...first, ...following]) {
        const held = heard.get(hearer.chat);
        // A chat that follows and is answered keeps what its follow asked of it.
        heard.set(hearer.chat, held === undefined ? hearer : { ...held, ...opt("follow", held.follow ?? hearer.follow) });
    }
    return [...heard.values()];
};
