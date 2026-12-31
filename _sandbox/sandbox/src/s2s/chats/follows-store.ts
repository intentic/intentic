import { S2sFollowSchema, type S2sFollow } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";
import type { ContactsStore } from "../contacts/contacts-store.js";
import type { ThreadsStore } from "../messages/threads-store.js";

// THE CHATS THAT FOLLOW A CONTACT (2026-12-31): each hears every message it sends, or every one in a thread of its, beside
// the chat the message answers (tell-chats.ts). A record of its own and no automation, so a message has one way into the
// chats here: a chat named, answered and following at once hears it once, and the message says who did.

export const s2sFollowsDocument = defineDocument({
    root: "history",
    path: "s2s/follows.json",
    // It names contacts, which do not travel either (contacts-store.ts).
    portability: "identity",
    schema: z.object({ follows: z.array(S2sFollowSchema) }),
});

export interface FollowsStore {
    readonly list: () => Promise<readonly S2sFollow[]>;
    // Adds one, in place of the same chat's follow of the same contact or thread.
    readonly set: (follow: S2sFollow) => Promise<S2sFollow>;
    // Ends every one `gone` answers true for; how many that was.
    readonly end: (gone: (follow: S2sFollow) => boolean) => Promise<number>;
}

const sameSubject = (left: S2sFollow, right: S2sFollow): boolean => left.chat === right.chat && left.contact === right.contact && left.thread === right.thread;

export const fileFollowsStore = (path: string): FollowsStore => {
    const file = openDocument(s2sFollowsDocument, path, { fallback: () => ({ follows: [] }), onUnreadable: "refuse" });
    return {
        list: async () => (await file.read()).follows,
        set: async (follow) => {
            let stands = follow;
            await file.update(({ follows }) => {
                const held = follows.find((each) => sameSubject(each, follow));
                // The same one with other words: its id and its place stay.
                stands = held === undefined ? follow : { ...follow, id: held.id, createdAt: held.createdAt };
                return { follows: held === undefined ? [...follows, stands] : follows.map((each) => (each === held ? stands : each)) };
            });
            return stands;
        },
        end: async (gone) => {
            let ended = 0;
            await file.update((current) => {
                const follows = current.follows.filter((follow) => !gone(follow));
                ended = current.follows.length - follows.length;
                return ended === 0 ? current : { follows };
            });
            return ended;
        },
    };
};

/** The contacts as everything here removes them: what followed one ends with it. */
export const endingFollowsOf = (contacts: ContactsStore, follows: Pick<FollowsStore, "end">): ContactsStore => ({
    ...contacts,
    remove: async (id) => {
        const removed = await contacts.remove(id);
        await follows.end((follow) => follow.contact === id);
        return removed;
    },
});

/** The threads the same: what followed one alone ends with it. */
export const endingThreadFollows = (threads: ThreadsStore, follows: Pick<FollowsStore, "end">): ThreadsStore => ({
    ...threads,
    remove: async (id) => {
        const removed = await threads.remove(id);
        await follows.end((follow) => follow.thread === id);
        return removed;
    },
});
