import { isLidJid, isPhoneJid } from "./content.js";
import type { StoreDb } from "./store-db.js";

// Everyone and every group the store knows, each once: a person's phone and @lid identities, their contacts and their
// chats joined into the one human they are.

// A human by both of their addresses and every name WhatsApp has for them.
interface Person {
    readonly phone?: string;
    readonly lid?: string;
    // Saved in the owner's address book.
    readonly name?: string;
    // The chat's title as the phone lists it (a group's subject, a DM's display name).
    readonly chatName?: string;
    // What the person calls themselves on WhatsApp (pushName).
    readonly notify?: string;
    readonly verified?: string;
    readonly username?: string;
}

// One person or group as the CLI shows it: where to send, and every name WhatsApp has for them.
export interface DirectoryEntry extends Person {
    // The chat JID to send to: an existing chat's own JID when there is one, else the @lid, else the phone JID.
    readonly jid: string;
    readonly kind: "dm" | "group";
    readonly lastAt?: number;
}

interface ContactRow {
    jid: string;
    phone: string | null;
    lid: string | null;
    name: string | null;
    notify: string | null;
    verified: string | null;
    username: string | null;
}

interface ChatRow {
    jid: string;
    name: string | null;
    kind: string;
    last_at: number | null;
}

// The fields WhatsApp gave a value, so that joining two sightings of a person never puts an absent one over a known one.
const known = (fields: { readonly [Field in keyof Person]: string | null | undefined }): Person =>
    Object.fromEntries(Object.entries(fields).flatMap(([field, value]) => (value === null || value === undefined ? [] : [[field, value]])));

// Both of the addresses a JID's owner has, by the @lid map read whole.
const addressBook = (db: StoreDb): ((jid: string) => Pick<Person, "phone" | "lid">) => {
    const lidToPhone = new Map<string, string>();
    const phoneToLid = new Map<string, string>();
    for (const row of db.all<{ lid: string; phone: string }>("SELECT lid, phone FROM lid_map")) {
        lidToPhone.set(row.lid, row.phone);
        phoneToLid.set(row.phone, row.lid);
    }
    return (jid) => {
        if (isLidJid(jid)) {
            return known({ phone: lidToPhone.get(jid), lid: jid });
        }
        return isPhoneJid(jid) ? known({ phone: jid, lid: phoneToLid.get(jid) }) : {};
    };
};

// One entry per human, contacts first and then whoever only a chat knows. What an earlier row said of a person stands.
const peopleIn = (db: StoreDb, chats: readonly ChatRow[]): Person[] => {
    const people = new Map<string, Person>();
    const addressesOf = addressBook(db);
    const see = (jid: string, said: Person): void => {
        const addresses = addressesOf(jid);
        const key = addresses.phone ?? addresses.lid ?? jid;
        people.set(key, { ...said, ...addresses, ...people.get(key) });
    };
    for (const { jid, phone, lid, name, notify, verified, username } of db.all<ContactRow>("SELECT * FROM contacts")) {
        see(phone ?? lid ?? jid, known({ lid, name, notify, verified, username }));
    }
    for (const chat of chats) {
        see(chat.jid, known({ chatName: chat.name }));
    }
    return [...people.values()];
};

// A chat's last activity; the store keeps 0 for one it was told nothing about.
const activeAt = (lastAt: number): { readonly lastAt?: number } => (lastAt === 0 ? {} : { lastAt });

const groupEntry = (chat: ChatRow): DirectoryEntry => ({
    jid: chat.jid,
    kind: "group",
    ...known({ chatName: chat.name }),
    ...activeAt(chat.last_at ?? 0),
});

// Where a person is written to: the chat WhatsApp already keeps for them; a new one through their @lid. One with
// neither address has nowhere to be written to, and is not listed.
const personEntry = (person: Person, chats: ReadonlyMap<string, ChatRow>): DirectoryEntry | undefined => {
    const lidChat = person.lid === undefined ? undefined : chats.get(person.lid);
    const phoneChat = person.phone === undefined ? undefined : chats.get(person.phone);
    const jid = lidChat?.jid ?? phoneChat?.jid ?? person.lid ?? person.phone;
    return jid === undefined ? undefined : { jid, kind: "dm", ...person, ...activeAt(Math.max(lidChat?.last_at ?? 0, phoneChat?.last_at ?? 0)) };
};

/** Every group the store knows, then every person. */
export const directoryOf = (db: StoreDb): DirectoryEntry[] => {
    const chats = db.all<ChatRow>("SELECT * FROM chats");
    const chatByJid = new Map(chats.map((chat) => [chat.jid, chat]));
    const direct = chats.filter((chat) => chat.kind !== "group");
    return [
        ...chats.filter((chat) => chat.kind === "group").map(groupEntry),
        ...peopleIn(db, direct).flatMap((person) => personEntry(person, chatByJid) ?? []),
    ];
};
