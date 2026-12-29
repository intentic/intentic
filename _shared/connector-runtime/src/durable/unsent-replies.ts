import { randomUUID } from "node:crypto";
import type { DaemonClient } from "../daemon.js";

// Text of a live answer its chat could not take for now, handed to the daemon's outbox (its listener-outbox.ts), which
// keeps it on disk and asks /deliver to post it until the chat takes it or a day has passed. While text for a place waits
// there, whatever is said there next goes behind it, so the chat reads in order. Which places wait is kept in memory: a
// restarted gateway posts live again at once.

// Where text goes, as /deliver names it: a channel, and the thread in it the conversation lives in.
export interface ReplyPlace {
    readonly channelId: string;
    readonly thread?: string;
}

export interface UnsentReplies {
    // Whether text for this place is still with the daemon.
    readonly waiting: (place: ReplyPlace) => boolean;
    // Hands over messages, each already cut to one the platform takes, in order. Rejects when the daemon did not keep them
    // (an older daemon has no such route).
    readonly keep: (place: ReplyPlace, texts: readonly string[]) => Promise<void>;
    // /deliver posted this id.
    readonly delivered: (id: string | undefined) => void;
}

const keyOf = ({ channelId, thread }: ReplyPlace): string => `${channelId}\u0000${thread ?? ""}`;

export const unsentReplies = (daemon: Pick<DaemonClient<unknown>, "owe">): UnsentReplies => {
    // The last id handed over for each place. The daemon posts a place's text in order, so once that one arrived nothing
    // waits; one the daemon gave up on is passed by the next text handed over behind it.
    const last = new Map<string, string>();
    return {
        waiting: (place) => last.has(keyOf(place)),
        keep: async (place, texts) => {
            const key = keyOf(place);
            const replies = texts.map((text) => ({ id: randomUUID(), text }));
            const before = last.get(key);
            const id = replies.at(-1)?.id;
            if (id === undefined) {
                return;
            }
            // Set before the daemon is asked, since it may post the text before it answers.
            last.set(key, id);
            try {
                await daemon.owe({ ...place, replies });
            } catch (error) {
                if (last.get(key) === id) {
                    if (before === undefined) {
                        last.delete(key);
                    } else {
                        last.set(key, before);
                    }
                }
                throw error;
            }
        },
        delivered: (id) => {
            for (const [key, waited] of last) {
                if (waited === id) {
                    last.delete(key);
                }
            }
        },
    };
};
