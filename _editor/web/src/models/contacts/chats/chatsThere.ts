import type { S2sThread, S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import type { AnsweredMessage } from "../messageDrafts";

// THE CHATS OVER THERE, as far as their messages name them: a contact's sandbox says nothing else of what is in it. Pure.

const received = (threads: readonly S2sThread[]): S2sThreadMessage[] =>
    threads.flatMap((thread) => thread.messages).filter((message) => message.direction === `in` && message.kind === `message`);
const newest = (messages: readonly S2sThreadMessage[]): S2sThreadMessage | undefined => messages.toSorted((a, b) => b.sentAt - a.sentAt)[0];

/** Every chat over there that wrote here, the last to write first. */
export const chatsThere = (threads: readonly S2sThread[]): string[] => [
    ...new Set(
        received(threads)
            .toSorted((a, b) => b.sentAt - a.sentAt)
            .flatMap(({ fromChat }) => (fromChat === undefined ? [] : [fromChat])),
    ),
];

/**
 * The chat over there that hears a message naming none, as that sandbox works it out: the one that sent the message it
 * answers, else the last to write in its thread. None where a person wrote that, and in a thread of its own.
 */
export const chatAnswered = (threads: readonly S2sThread[], thread: string | undefined, answers: AnsweredMessage | undefined): string | undefined => {
    if (answers?.direction === `in`) {
        return answers.fromChat;
    }
    const into = answers?.thread ?? thread;
    return newest(received(threads.filter((held) => held.thread.id === into)))?.fromChat;
};
