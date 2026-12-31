import { sandboxNotePrompt } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import { chatsGranted, type S2sHeardBy } from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { StoredMessage, ThreadsStore } from "../messages/threads-store.js";
import type { ChatDoors } from "./chat-doors.js";
import type { FollowsStore } from "./follows-store.js";
import { type Hearer, hearersOf } from "./hearers.js";

// A FILED MESSAGE SAID INTO THE CHATS THAT HEAR IT (2026-12-31), once its sender has its answer, and written on the message:
// each chat, why it heard it and how it landed, so its thread says who has it and a person sees which chat a contact reached.

export interface TellDeps {
    readonly threads: Pick<ThreadsStore, "get" | "changeMessage">;
    readonly follows: FollowsStore;
    readonly doors: ChatDoors;
    readonly logger: Pick<Logger, "warn">;
}

const wordsFor = (contact: ContactRow, thread: string, message: StoredMessage, hearer: Hearer, others: readonly string[]): string =>
    sandboxNotePrompt({
        sandbox: contact.name ?? contact.document.name,
        from: contact.scope.kind === "person" ? { person: contact.scope.person } : { address: contact.address },
        text: message.text,
        files: message.attachments.length,
        thread,
        message: message.id,
        why: hearer.why,
        ...opt("follows", hearer.follow === undefined ? undefined : { whole: hearer.follow.thread === undefined, ...opt("ask", hearer.follow.ask) }),
        others,
        ...opt("chat", message.fromChat),
        ...opt("replyTo", contact.theirGrants?.message === true ? contact.id : undefined),
    });

// The chats still here to hear it: a follow whose chat is gone ends, one off the board or whose people may no longer read
// the contact stays quiet, and the chat answered or named is told whatever its standing, so the message can say it was not.
const stillHearing = async ({ follows, doors }: TellDeps, contact: ContactRow, hearers: readonly Hearer[]): Promise<readonly Hearer[]> => {
    const following = hearers.filter((hearer) => hearer.why === "follows");
    const gone = new Set(following.filter(({ chat }) => doors.standing(chat) === "gone").map(({ chat }) => chat));
    if (gone.size > 0) {
        await follows.end((follow) => gone.has(follow.chat));
    }
    const heard = await Promise.all(hearers.map(async (hearer) => hearer.why !== "follows" || (doors.standing(hearer.chat) === "open" && (await doors.mayHear(contact, hearer.chat)))));
    return hearers.filter((_hearer, at) => heard[at]);
};

/** Says a received message into every chat here that hears it, and writes on it which did. */
export const tellChats = async (deps: TellDeps, contact: ContactRow, thread: string, id: string): Promise<void> => {
    const record = await deps.threads.get(thread);
    const message = record?.messages.find((held) => held.id === id);
    if (record === undefined || message === undefined) {
        return;
    }
    const grant = chatsGranted(contact.grants);
    const hearers = await stillHearing(deps, contact, hearersOf(message, { thread: record, contact: contact.id, grant, follows: await deps.follows.list() }));
    if (hearers.length === 0) {
        return;
    }
    const heardBy = await Promise.all(
        hearers.map(async (hearer): Promise<S2sHeardBy> => {
            const others = hearers.filter(({ chat }) => chat !== hearer.chat).map(({ chat }) => chat);
            const landed = await deps.doors.say(contact, hearer.chat, wordsFor(contact, thread, message, hearer, others)).catch((error: Error) => {
                deps.logger.warn({ err: error, message: id, conversation: hearer.chat }, "s2s: a contact's message could not be said into a chat");
                return { how: "held" as const, reason: "it could not be said into the chat" };
            });
            return { chat: hearer.chat, why: hearer.why, ...landed };
        }),
    );
    await deps.threads.changeMessage(thread, id, (held) => ({ ...held, heardBy }));
};
