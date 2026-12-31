import type { FollowsStore } from "./chats/follows-store.js";
import type { ContactsStore } from "./contacts/contacts-store.js";
import type { OutboxRows } from "./messages/outbox-rows.js";
import type { ThreadsStore } from "./messages/threads-store.js";

// WHAT THE MESSAGES PAGE IS TOLD: every write to the threads, the contacts, the follows and the outbox rows, said once it is done, so
// the daemon pushes it to every open window (the `messages` runtime domain, s2s-slice.ts) instead of each one polling for
// it. Reads pass through untouched; a write that throws says nothing. Said without a word of what moved: each window
// reads back only what it may see.

const after =
    <A extends unknown[], R>(write: (...args: A) => Promise<R>, changed: () => void) =>
    async (...args: A): Promise<R> => {
        const result = await write(...args);
        changed();
        return result;
    };

export const announcedThreads = (threads: ThreadsStore, changed: () => void): ThreadsStore => ({
    ...threads,
    file: after(threads.file, changed),
    changeMessage: after(threads.changeMessage, changed),
    markRead: after(threads.markRead, changed),
    remove: after(threads.remove, changed),
});

export const announcedContacts = (contacts: ContactsStore, changed: () => void): ContactsStore => ({
    ...contacts,
    put: after(contacts.put, changed),
    change: after(contacts.change, changed),
    remove: after(contacts.remove, changed),
});

export const announcedFollows = (follows: FollowsStore, changed: () => void): FollowsStore => ({
    ...follows,
    set: after(follows.set, changed),
    end: after(follows.end, changed),
});

export const announcedOutboxRows = (rows: OutboxRows, changed: () => void): OutboxRows => ({
    ...rows,
    insert: after(rows.insert, changed),
    write: after(rows.write, changed),
    remove: after(rows.remove, changed),
    unstage: after(rows.unstage, changed),
});
