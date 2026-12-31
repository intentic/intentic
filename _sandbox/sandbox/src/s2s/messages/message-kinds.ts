import type { S2sPayloadOf } from "@intentic/sandbox-contract/schemas/s2s";
import type { ChatDoors } from "../chats/chat-doors.js";
import type { FollowsStore } from "../chats/follows-store.js";
import { tellChats } from "../chats/tell-chats.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { S2sHearing } from "../heard.js";
import type { S2sDeps } from "../s2s-service.js";
import { fromContact, type S2sKindOutcome, type S2sKinds, type S2sReceived } from "./kinds.js";
import { filesOf } from "./send-message.js";
import type { LargeFiles } from "./large-files.js";
import { attachmentsOf, type StoredLarge, type StoredMessage, type ThreadsStore } from "./threads-store.js";
import { opt } from "../../opt.js";

// A MESSAGE, ITS RECEIPT AND WHAT CHANGES IT, received: a message is filed into the contact's
// thread its envelope names, its files beside it, unread, then said into the chats here that hear it (chats/tell-chats.ts)
// and heard by automations; one naming a chat it may not reach is refused; a receipt marks a sent message as read over there; the
// contact's reactions stand on the message they name, either side's, and its new words replace those of a message it sent.
// A change is no news of its own: it marks nothing unread, no automation hears it and it wakes nothing, so a contact cannot
// start anything here by changing what was already answered. One about a message no longer here is taken and dropped,
// since its thread was removed.

export interface MessageKindDeps {
    readonly threads: ThreadsStore;
    // The files that came ahead of their message.
    readonly large: Pick<LargeFiles, "whole">;
    readonly heard: S2sHearing;
    readonly roster: S2sDeps["roster"];
    readonly follows: FollowsStore;
    // Absent (a suite with no chats), a message is said into none and one naming a chat is refused.
    readonly chats?: ChatDoors | undefined;
    readonly logger: S2sDeps["logger"];
}

// Why a message may not be said into the chat it names; undefined when it may, or names none.
const chatRefusal = async ({ chats, roster, threads }: MessageKindDeps, row: ContactRow, chat: string | undefined): Promise<string | undefined> => {
    if (chat === undefined) {
        return undefined;
    }
    const person = row.scope.kind === "person" ? (await roster()).callerOf(row.scope.person) : undefined;
    return chats === undefined ? "no message reaches a chat here" : chats.refusal(row, chat, person, async () => threads.wrote(row.id, chat));
};

// The files a message names as sent ahead of it, all of them here; undefined while one is not, which its sender hears as
// "not yet" and sends the rest of.
const arrivedAhead = async (deps: MessageKindDeps, row: ContactRow, id: string, named: S2sPayloadOf<"message">["large"]): Promise<readonly StoredLarge[] | undefined> => {
    const files = (named ?? []).map((file, large): StoredLarge => ({ ...file, large }));
    for (const { large, size } of files) {
        if (!(await deps.large.whole({ contact: row.id, message: id, file: large, size }))) {
            return undefined;
        }
    }
    return files;
};

const message = async (deps: MessageKindDeps, row: ContactRow, received: S2sReceived<"message">): Promise<S2sKindOutcome> => {
    const { threads, heard } = deps;
    const { header, payload, receivedAt } = received;
    const toChat = payload.toChat ?? payload.wake;
    const unreachable = await chatRefusal(deps, row, toChat);
    if (unreachable !== undefined) {
        return { refused: "floor", error: unreachable };
    }
    const riding = filesOf(payload.attachments);
    if ("error" in riding) {
        return { refused: "malformed", error: riding.error };
    }
    const ahead = await arrivedAhead(deps, row, header.id, payload.large);
    if (ahead === undefined) {
        return { refused: "unready", error: "its large files have not all arrived" };
    }
    const files = [...riding, ...ahead];
    if (new Set(files.map((file) => file.name)).size !== files.length) {
        return { refused: "malformed", error: "two files share a name" };
    }
    const filed = await threads.file(
        { contact: row.id, wire: header.thread ?? header.id },
        {
            id: header.id,
            direction: "in",
            kind: "message",
            ...opt("subject", payload.subject),
            text: payload.text,
            attachments: attachmentsOf(files),
            ...opt("as", header.as),
            ...opt("replyTo", header.replyTo),
            ...opt("task", payload.task),
            ...opt("toChat", toChat),
            ...opt("fromChat", payload.fromChat),
            sentAt: header.sentAt,
            receivedAt,
            read: false,
        },
        files,
        { envelope: received.envelope, key: received.key },
    );
    if (filed.kind !== "filed") {
        return filed.kind === "full" ? { refused: "rate", error: filed.reason } : { refused: "malformed", error: filed.reason };
    }
    const event = {
        event: "message",
        contact: row,
        thread: filed.thread,
        envelope: header.id,
        subject: payload.subject,
        text: payload.text,
        attachments: files.map((file) => file.name),
        ...opt("task", payload.task),
        at: receivedAt,
    } as const;
    const { chats: doors, follows, logger } = deps;
    return {
        stored: true,
        after: async () => {
            if (doors !== undefined) {
                await tellChats({ threads, follows, doors, logger }, row, filed.thread, header.id);
            }
            await heard(event);
        },
    };
};

// The contact's change to one message of a thread with it. Two changes may arrive the other way round, so `change` answers
// the message as it was for one older than what stands.
const changed = async (threads: ThreadsStore, row: ContactRow, of: string, change: (held: StoredMessage) => StoredMessage): Promise<S2sKindOutcome> => {
    const thread = await threads.ofMessage(of);
    if (thread?.contact === row.id) {
        await threads.changeMessage(thread.id, of, change);
    }
    return { stored: true };
};

const receipt = async (threads: ThreadsStore, row: ContactRow, { payload }: S2sReceived<"receipt">): Promise<S2sKindOutcome> =>
    payload.read ? changed(threads, row, payload.of, (held) => (held.direction === "out" ? { ...held, theyReadAt: payload.at } : held)) : { stored: true };

const reactions = async (threads: ThreadsStore, row: ContactRow, { payload }: S2sReceived<"message.reactions">): Promise<S2sKindOutcome> =>
    changed(threads, row, payload.of, (held) =>
        held.kind !== "message" || payload.at <= (held.reactions?.theirs?.at ?? 0)
            ? held
            : { ...held, reactions: { ...held.reactions, theirs: { emojis: [...new Set(payload.emojis)], at: payload.at } } },
    );

// Only a message it sent, and never down to nothing: an edit is no way to take a message back.
const edit = async (threads: ThreadsStore, row: ContactRow, { payload }: S2sReceived<"message.edit">): Promise<S2sKindOutcome> => {
    if (payload.text.trim() === "") {
        return { refused: "malformed", error: "a message is edited to other words, not to none" };
    }
    return changed(threads, row, payload.of, (held) =>
        held.direction !== "in" || held.kind !== "message" || held.text === payload.text || payload.at <= (held.edited?.at ?? 0)
            ? held
            : { ...held, text: payload.text, edited: { at: payload.at } },
    );
};

/** Registers `message`, `receipt` and the two changes to a message with the inbox. */
export const registerMessageKinds = (deps: MessageKindDeps, kinds: Pick<S2sKinds, "register">): void => {
    const { threads } = deps;
    kinds.register("message", fromContact("sends messages", (row, received) => message(deps, row, received)));
    kinds.register("message.reactions", fromContact("reacts to messages", (row, received) => reactions(threads, row, received)));
    kinds.register("message.edit", fromContact("edits its messages", (row, received) => edit(threads, row, received)));
    kinds.register("receipt", fromContact("sends receipts", (row, received) => receipt(threads, row, received)));
};
