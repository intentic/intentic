import { bareJid, isGroupJid, isLidJid, isPhoneJid } from "./content.js";
import type { StoreDb } from "./store-db.js";

// Who the account knows and where they are written to: contacts, the @lid map that joins a person's two addresses, and
// the chats. Every address is stored without its device suffix.

export interface ContactInput {
    readonly id: string;
    readonly lid?: string | null | undefined;
    readonly phoneNumber?: string | null | undefined;
    readonly name?: string | null | undefined;
    readonly notify?: string | null | undefined;
    readonly verifiedName?: string | null | undefined;
    readonly username?: string | null | undefined;
}

export interface ChatInput {
    readonly id: string;
    readonly name?: string | null | undefined;
    // Epoch seconds of the chat's last activity.
    readonly lastAt?: number | null | undefined;
}

export interface People {
    readonly upsertContacts: (contacts: readonly ContactInput[]) => void;
    readonly upsertChats: (chats: readonly ChatInput[]) => void;
    readonly mapLid: (lid: string, phone: string) => void;
    readonly phoneForLid: (lid: string) => string | undefined;
    readonly lidForPhone: (phone: string) => string | undefined;
    // The best name for a person or chat JID, saved name first.
    readonly nameOf: (jid: string) => string | undefined;
    // The chat to address a phone JID through, without asking the network: see DirectoryEntry.jid.
    readonly chatForPhone: (phone: string, knownLid?: string) => string;
    readonly contactCount: () => number;
}

// Absent, null and "" all mean "WhatsApp did not say"; none of them may erase a name already known.
const present = (value: string | null | undefined): string | null =>
    value === undefined || value === null || value.trim() === "" ? null : value.trim();

// Chats that are neither a person nor a group: status updates, broadcast lists, channels.
export const ignoredChat = (jid: string): boolean => jid === "status@broadcast" || jid.endsWith("@broadcast") || jid.endsWith("@newsletter");

const phoneForLid = (db: StoreDb, lid: string): string | undefined =>
    db.first<{ phone: string }>("SELECT phone FROM lid_map WHERE lid = ?", bareJid(lid))?.phone;

const lidForPhone = (db: StoreDb, phone: string): string | undefined =>
    db.first<{ lid: string }>("SELECT lid FROM lid_map WHERE phone = ? LIMIT 1", bareJid(phone))?.lid;

const mapLid = (db: StoreDb, lid: string, phone: string): void => {
    if (isLidJid(lid) && isPhoneJid(phone)) {
        db.run("INSERT INTO lid_map (lid, phone) VALUES (?, ?) ON CONFLICT(lid) DO UPDATE SET phone = excluded.phone", bareJid(lid), bareJid(phone));
    }
};

// Notes a chat, its name when WhatsApp said one, and when it was last active when that is later than what is known.
export const upsertChat = (db: StoreDb, jid: string, name: string | null, lastAt: number | null): void =>
    db.run(
        `INSERT INTO chats (jid, name, kind, last_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(jid) DO UPDATE SET name = COALESCE(excluded.name, name), last_at = MAX(COALESCE(last_at, 0), COALESCE(excluded.last_at, 0))`,
        jid,
        name,
        isGroupJid(jid) ? "group" : "dm",
        lastAt,
    );

// Both of a contact's addresses, as far as the contact itself, its JID and the @lid map tell them.
const addressesOf = (db: StoreDb, id: string, contact: ContactInput) => {
    const lid = present(contact.lid) ?? (isLidJid(id) ? id : null);
    const phone = present(contact.phoneNumber) ?? (isPhoneJid(id) ? id : null) ?? (lid === null ? null : (phoneForLid(db, lid) ?? null));
    return { phone: phone === null ? null : bareJid(phone), lid: lid === null ? null : bareJid(lid) };
};

const upsertContact = (db: StoreDb, contact: ContactInput): void => {
    const id = bareJid(contact.id);
    if (ignoredChat(id)) {
        return;
    }
    // History sync lists every conversation as a "contact", groups included: a group's name is its subject.
    if (isGroupJid(id)) {
        upsertChat(db, id, present(contact.name) ?? present(contact.notify), null);
        return;
    }
    const { phone, lid } = addressesOf(db, id, contact);
    if (lid !== null && phone !== null) {
        mapLid(db, lid, phone);
    }
    db.run(
        `INSERT INTO contacts (jid, phone, lid, name, notify, verified, username) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(jid) DO UPDATE SET
            phone = COALESCE(excluded.phone, phone), lid = COALESCE(excluded.lid, lid),
            name = COALESCE(excluded.name, name), notify = COALESCE(excluded.notify, notify),
            verified = COALESCE(excluded.verified, verified), username = COALESCE(excluded.username, username)`,
        phone ?? lid ?? id,
        phone,
        lid,
        present(contact.name),
        present(contact.notify),
        present(contact.verifiedName),
        present(contact.username),
    );
};

const nameOf = (db: StoreDb, jid: string): string | undefined => {
    const bare = bareJid(jid);
    const chat = db.first<{ name: string | null }>("SELECT name FROM chats WHERE jid = ?", bare);
    if (isGroupJid(bare)) {
        return chat?.name ?? undefined;
    }
    const phone = isPhoneJid(bare) ? bare : phoneForLid(db, bare);
    const lid = isLidJid(bare) ? bare : phone === undefined ? undefined : lidForPhone(db, phone);
    const rows = db.all<{ name: string | null; notify: string | null; verified: string | null }>(
        "SELECT name, notify, verified FROM contacts WHERE jid IN (?, ?, ?) OR phone = ? OR lid = ?",
        bare,
        phone ?? "",
        lid ?? "",
        phone ?? "",
        lid ?? "",
    );
    return (
        rows.find((row) => row.name !== null)?.name ??
        chat?.name ??
        rows.find((row) => row.notify !== null)?.notify ??
        rows.find((row) => row.verified !== null)?.verified ??
        undefined
    );
};

const chatForPhone = (db: StoreDb, phone: string, knownLid?: string): string => {
    const phoneJid = bareJid(phone);
    const lid = lidForPhone(db, phoneJid) ?? (knownLid === undefined ? undefined : bareJid(knownLid));
    const has = (jid: string): boolean => db.first("SELECT 1 AS hit FROM chats WHERE jid = ?", jid) !== undefined;
    if (lid !== undefined && has(lid)) {
        return lid;
    }
    if (has(phoneJid)) {
        return phoneJid;
    }
    return lid ?? phoneJid;
};

export const createPeople = (db: StoreDb): People => ({
    upsertContacts: (contacts) =>
        db.transaction(() => {
            for (const contact of contacts) {
                upsertContact(db, contact);
            }
        }),
    upsertChats: (chats) =>
        db.transaction(() => {
            for (const chat of chats) {
                const jid = bareJid(chat.id);
                if (!ignoredChat(jid)) {
                    upsertChat(db, jid, present(chat.name), chat.lastAt ?? null);
                }
            }
        }),
    mapLid: (lid, phone) => mapLid(db, lid, phone),
    phoneForLid: (lid) => phoneForLid(db, lid),
    lidForPhone: (phone) => lidForPhone(db, phone),
    nameOf: (jid) => nameOf(db, jid),
    chatForPhone: (phone, knownLid) => chatForPhone(db, phone, knownLid),
    contactCount: () => db.first<{ n: number }>("SELECT COUNT(*) AS n FROM contacts")?.n ?? 0,
});
