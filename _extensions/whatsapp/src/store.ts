import { openStoreDb, type StoreMeta } from "./store-db.js";
import { type DirectoryEntry, directoryOf } from "./store-directory.js";
import { createMessageLog, type MessageLog } from "./store-messages.js";
import { createPeople, type People } from "./store-people.js";
import { ranked, type Resolution, resolveName } from "./name-search.js";

// What this linked device has learned about its account, kept across restarts in one SQLite file inside the session
// dir, so unlinking (which wipes that dir) takes it along. WhatsApp hands a linked device the address book, chat list
// and recent messages ONCE, right after pairing, then only deltas; a device that drops them has no way to ask again
// short of a resync. Holds:
// - contacts: who the owner saved (name) and what people call themselves (notify), keyed by phone JID when known;
// - lid_map: WhatsApp's privacy ids (@lid) to phone JIDs, since a person may write from either;
// - chats: every chat seen, with its name (a group's subject, a DM's contact name);
// - messages: a bounded per-chat log, the history the agent can read back, with each raw message for media
//   download, quoting and answering WhatsApp's retry requests.
// Baileys-free: raw messages arrive already serialized, so the store is testable without a socket. The parts share one
// handle (store-db.ts): store-people.ts writes the first three tables, store-messages.ts the log, and
// store-directory.ts reads people and chats back as one list.

export interface WaStore extends People, MessageLog, StoreMeta {
    // Everyone and every group this store knows, people merged across their phone and @lid identities.
    readonly directory: () => DirectoryEntry[];
    // Ranked name/number search over the directory.
    readonly search: (query: string) => DirectoryEntry[];
    // One chat for free text: a unique exact or prefix name match, else the candidates, else nothing.
    readonly resolve: (query: string) => Resolution;
}

export const openWaStore = (path: string): WaStore => {
    const db = openStoreDb(path);
    return {
        ...createPeople(db),
        ...createMessageLog(db),
        directory: () => directoryOf(db),
        search: (query) => ranked(directoryOf(db), query).map((match) => match.entry),
        resolve: (query) => resolveName(directoryOf(db), query),
        meta: db.meta,
        setMeta: db.setMeta,
        close: db.close,
    };
};
