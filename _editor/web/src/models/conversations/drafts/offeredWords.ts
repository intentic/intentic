import type { Conversation } from "../session/conversation";

// WORDS THE APP PUTS IN A COMPOSER FOR THE READER TO SEND (a first task, a set-up ask, an ask an agent should get), and
// the one rule they go in by: never over words of the reader's. (2026-12-25) "Act with agent" on a message wrote its ask
// over a message being prepared for other work, since a composer nothing had been sent from yet passed for an empty one.

/** Whether the composer holds only what was last offered there, unchanged: nothing of the reader's, so the next offer may take its place. */
export const holdsOffer = (conversation: Conversation): boolean =>
    conversation.offered.value !== undefined &&
    conversation.draft.value === conversation.offered.value &&
    conversation.attachments.value.length === 0 &&
    conversation.turn.outbox.entries.value.length === 0;

/** Puts `words` in a composer: in place of an offer nobody touched, and after anything the reader wrote. */
export const offerWords = (conversation: Conversation, words: string): void => {
    const written = holdsOffer(conversation) ? `` : conversation.draft.value.trimEnd();
    conversation.offered.value = written === `` ? words : undefined;
    conversation.draft.value = written === `` ? words : `${written}\n\n${words}`;
};
