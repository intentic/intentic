import { randomUUID } from "node:crypto";
import { chatsGranted, type S2sFollow, type S2sFollowSet } from "@intentic/sandbox-contract/schemas/s2s";
import type { Actor } from "../../auth/actor.js";
import { refusedWith } from "../../http/refusal.js";
import { opt } from "../../opt.js";
import { mayUse, type S2sAsker } from "../askers.js";
import type { S2s } from "../s2s-service.js";

// SETTING AND ENDING A FOLLOW (2026-12-31), over a contact whoever asks may use. A turn sets and ends its own chat's alone,
// so no agent has a contact's words start turns in another's; a person, any chat they are shown, as long as the people that
// chat acts for may read the contact.

type Following = Pick<S2s, "contacts" | "threads" | "follows" | "chats">;

const chatOf = (asker: S2sAsker, actor: Actor, chats: NonNullable<S2s["chats"]>, named: string | undefined): string => {
    if (asker.kind === "turn") {
        if (named !== undefined && named !== asker.conversationId) {
            throw refusedWith(403, "a turn sets this for its own chat alone: ask that chat to follow the contact itself (`agents message`)");
        }
        return asker.conversationId;
    }
    if (named === undefined) {
        throw refusedWith(400, "name the chat that is to follow");
    }
    if (actor.kind !== "person" || !chats.shownTo(actor.reach, named)) {
        throw refusedWith(404, `no chat ${named} here for you`);
    }
    return named;
};

export const setFollow = async (s2s: Following, asker: S2sAsker, actor: Actor, asked: S2sFollowSet): Promise<S2sFollow> => {
    const row = await s2s.contacts.get(asked.contact);
    if (row === undefined || asker.kind === "nobody" || !mayUse(asker, row.scope)) {
        throw refusedWith(404, `no contact ${asked.contact} you may use here`);
    }
    const { chats } = s2s;
    if (chats === undefined || chatsGranted(row.grants) === "off") {
        throw refusedWith(409, `the messages of ${row.name ?? row.document.name} reach no chat here: a person allows it on the contact, in Contacts`);
    }
    const thread = asked.thread === undefined ? undefined : await s2s.threads.get(asked.thread);
    if (asked.thread !== undefined && thread?.contact !== row.id) {
        throw refusedWith(404, `no thread ${asked.thread} with that contact here`);
    }
    const chat = chatOf(asker, actor, chats, asked.chat);
    if (!(await chats.mayHear(row, chat))) {
        throw refusedWith(403, "whoever that chat works for may not read this contact's messages");
    }
    return s2s.follows.set({
        id: randomUUID(),
        contact: row.id,
        ...opt("thread", thread?.id),
        ...opt("ask", asked.ask),
        chat,
        by: asker.kind === "turn" ? { kind: "conversation", id: asker.conversationId } : { kind: "person", email: asker.email },
        createdAt: Date.now(),
    });
};

export const endFollow = async (s2s: Following, asker: S2sAsker, id: string): Promise<void> => {
    const follow = (await s2s.follows.list()).find((held) => held.id === id);
    const row = follow === undefined ? undefined : await s2s.contacts.get(follow.contact);
    if (follow === undefined || row === undefined || !mayUse(asker, row.scope)) {
        throw refusedWith(404, `no follow ${id} here for you`);
    }
    if (asker.kind === "turn" && asker.conversationId !== follow.chat) {
        throw refusedWith(403, "a turn ends its own chat's follow alone");
    }
    await s2s.follows.end((held) => held.id === id);
};
