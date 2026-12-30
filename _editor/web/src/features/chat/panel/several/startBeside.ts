import type { Conversation } from "../../../../models/conversations/session/conversation";
import { dressAs, holdAgain, takesSeveral } from "../../../../models/conversations/session/picks/severalStarts";
import { noticeFailure } from "../../../../models/conversations/transcript/sandboxNotice";
import { activeId, conversations, panes, setConversations } from "../../../../models/conversations/tabs/useChat-tabs";

// One message starting several conversations (severalStarts.ts): the chat's own and one more per further model, each by the
// composer's one way of sending (`deliver`, composerSpend.ts). They go out together, so one the sandbox turns away, or that
// waits for its allowance, keeps none of the others.

// The further starts as chats of their own, beside the one they were written in. The reader stays where they are.
const openAfter = (chat: Conversation, beside: readonly Conversation[]): void => {
    const at = conversations.value.indexOf(chat) + 1;
    const next = at === 0 ? [...conversations.value, ...beside] : conversations.value.toSpliced(at, 0, ...beside);
    setConversations(next, activeId.value, `started-beside`);
};

// Turned away with the chat's own words, which stand in its box again: held there as before the press, so pressing again
// starts what did not start, once. Not one somebody opened or wrote in meanwhile, which keeps its words and its tab.
const foldBack = (chat: Conversation, start: Conversation, said: string): void => {
    const turnedAway = chat.turn.refused.value !== undefined && start.turn.refused.value !== undefined;
    const untouched = start.draft.value.trim() === said && !panes.value.includes(start.conversationId);
    if (!turnedAway || !untouched || !takesSeveral(chat) || !chat.startedBeside.value.includes(start)) {
        return;
    }
    chat.startedBeside.value = chat.startedBeside.value.filter((other) => other !== start);
    holdAgain(chat, start);
    setConversations(
        conversations.value.filter((tab) => tab !== start),
        activeId.value,
        `start-turned-away`,
    );
};

/** Sends the chat's words `said`, and the same words in each of `beside`, which open as chats of their own. */
export const startBeside = (chat: Conversation, beside: readonly Conversation[], said: string, deliver: (to: Conversation) => Promise<void>): void => {
    beside.forEach((start) => dressAs(start, chat));
    chat.startedBeside.value = [...chat.startedBeside.value, ...beside];
    const own = deliver(chat);
    const sent = beside.map((start) => ({ start, gone: deliver(start) }));
    openAfter(chat, beside);
    // Each answers at its turn's end, or at once where the sandbox turned the words away.
    for (const { start, gone } of sent) {
        void Promise.allSettled([own, gone]).then(() => foldBack(chat, start, said));
    }
};

/**
 * Why a further start is not under way, in the reader's words: turned away at the sandbox's door, or taken and stopped
 * before the model said anything (no sign-in, a spent allowance, no room on the machine), where the words wait in its own
 * queue. Undefined once it runs, and for one that waits by itself for its time.
 */
export const notStartedWhy = (start: Conversation): string | undefined => {
    const turnedAway = start.turn.refused.value;
    if (turnedAway !== undefined) {
        return turnedAway;
    }
    const rows = start.transcript.messages.value;
    if (start.turn.streaming.value || rows.some((row) => row.role === `assistant`)) {
        return undefined;
    }
    return rows.map((row) => (row.role === `notice` ? noticeFailure(row)?.line : undefined)).findLast((line) => line !== undefined);
};
