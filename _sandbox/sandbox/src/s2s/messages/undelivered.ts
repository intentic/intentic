import type { StoredMessage } from "./threads-store.js";

// WHAT A THREAD STILL OWES ITS READER about delivery: the sent messages let go undelivered that nothing has got through
// since, which the contact's row on the Messages page and `messages` count. A later message in the thread delivered, or
// anything heard from the contact after it (any envelope it sent, a receipt included, moves its `lastSeenAt`), shows the
// two sides talk again. The message's own line in the thread still says it was not delivered, with Send again; only the
// row stops saying something there needs a look, which it went on saying, for good, over a conversation going fine after
// one refused while the two sides spoke different versions (2026-12-07).

/** How many of a thread's messages were let go undelivered with nothing got through since, given when the contact was last heard from. */
export const undeliveredOf = (messages: readonly StoredMessage[], heardAt: number | undefined): number => {
    const through = messages.reduce((latest, message) => (message.direction === "out" && message.delivery?.state === "sent" ? Math.max(latest, message.sentAt) : latest), heardAt ?? 0);
    return messages.filter((message) => message.delivery?.state === "undelivered" && message.sentAt > through).length;
};
