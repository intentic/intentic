import type { ConversationQueue, QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import { type BookedGroup, bookedGroups, goesAt, heldBy, soonestFirst } from "../../drafts/bookings";
import type { OutboxEntry } from "../sendOutbox";
import type { SentWords } from "./wordsInFlight";

/* WHAT STANDS AT A CHAT'S FOOT, below everything a turn has shown: a person's words that wait, or are on their way. They are
   kept by four different things (the queue, words in flight, the outbox, the bookings among the queue), and where each stands
   is decided here and nowhere else.

   THE ORDER IS THE ORDER THEY GO, so words that go next move up into the transcript past nothing. Drawn by a component per
   keeper instead, each always above the next, a held message that went out jumped below one booked for 55 minutes later and
   stood there until its turn was read (chalk-kzgm, 2026-12-29).

   1. Words a turn has already, then those a press just let go.
   2. What a Stop or a refusal holds, at the queue's head.
   3. Words sent since, which join the queue behind those: on their way, or waiting for a sandbox that does not answer.
   4. Words booked for later, soonest first; after another agent's work last, whose moment nobody knows. */

export type FootPart =
    | { readonly kind: `sending`; readonly key: string; readonly words: SentWords }
    | { readonly kind: `held`; readonly key: `held`; readonly messages: readonly QueuedMessage[] }
    | { readonly kind: `unsent`; readonly key: string; readonly entry: OutboxEntry }
    | { readonly kind: `booked`; readonly key: string; readonly group: BookedGroup };

export interface Waiting {
    readonly queue: ConversationQueue | undefined;
    readonly sent: readonly SentWords[];
    readonly outbox: readonly OutboxEntry[];
}

interface Placed {
    readonly at: number;
    readonly part: FootPart;
}
const inOrder = (placed: readonly Placed[]): FootPart[] => soonestFirst(placed).map(({ part }) => part);

// When words not in the queue yet go, by the booking they were sent with; undefined for words that go as soon as they can.
const bookedFor = ({ sendAt, sendAfter }: { readonly sendAt?: number | undefined; readonly sendAfter?: string | undefined }): number | undefined =>
    sendAfter === undefined ? sendAt : Number.POSITIVE_INFINITY;

export const footOf = ({ queue, sent, outbox }: Waiting): readonly FootPart[] => {
    const held = heldBy(queue);
    const taken: FootPart[] = [];
    const released: FootPart[] = [];
    const since: Placed[] = [];
    const booked = bookedGroups(queue).map((group): Placed => ({ at: goesAt(group.booking), part: { kind: `booked`, key: group.ids.join(` `), group } }));
    const place = (part: FootPart, sentAt: number, later: number | undefined): void => {
        if (later === undefined) {
            since.push({ at: sentAt, part });
        } else {
            booked.push({ at: later, part });
        }
    };
    for (const words of sent) {
        const part: FootPart = { kind: `sending`, key: words.key, words };
        if (words.standing === `taken`) {
            taken.push(part);
        } else if (words.standing === `released`) {
            released.push(part);
        } else {
            place(part, words.sentAt, bookedFor(words.booking ?? {}));
        }
    }
    for (const entry of outbox) {
        place({ kind: `unsent`, key: entry.messageId, entry }, entry.sentAt, bookedFor(entry.body));
    }
    const hold: readonly FootPart[] = held.length === 0 ? [] : [{ kind: `held`, key: `held`, messages: held }];
    return [...taken, ...released, ...hold, ...inOrder(since), ...inOrder(booked)];
};
