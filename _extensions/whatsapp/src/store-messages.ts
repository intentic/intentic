import { bareJid } from "./content.js";
import type { StoreDb } from "./store-db.js";
import { ignoredChat, upsertChat } from "./store-people.js";

// A bounded log per chat: the history the agent can read back, with each raw message for media download, quoting and
// answering WhatsApp's retry requests.

// Messages kept per chat; the oldest go first. The phone keeps the full history and can be asked for more.
export const MESSAGES_PER_CHAT = 1_000;

export interface StoredMessage {
    readonly chat: string;
    readonly id: string;
    readonly fromMe: boolean;
    // Raw JID of who wrote it (phone or @lid); absent for our own sends.
    readonly author?: string | undefined;
    readonly authorName?: string | undefined;
    readonly text: string;
    // Epoch seconds.
    readonly ts: number;
    // The whole message, serialized by the caller (BufferJSON), for download, quoting and retry answers.
    readonly raw?: string | undefined;
}

export interface MessageRow extends StoredMessage {
    readonly raw?: string;
}

export interface MessageLog {
    readonly addMessages: (messages: readonly StoredMessage[]) => void;
    readonly editMessage: (chat: string, id: string, text: string) => void;
    readonly deleteMessage: (chat: string, id: string) => void;
    // Oldest first, the last `limit` messages of the chat (before `beforeTs` seconds when given).
    readonly recent: (chat: string, limit: number, beforeTs?: number) => MessageRow[];
    readonly oldest: (chat: string) => MessageRow | undefined;
    readonly countIn: (chat: string) => number;
    // A message by id, narrowed to one chat when the id alone could collide.
    readonly message: (id: string, chat?: string) => MessageRow | undefined;
}

interface RawMessageRow {
    chat: string;
    id: string;
    from_me: number;
    author: string | null;
    author_name: string | null;
    text: string;
    ts: number;
    raw: string | null;
}

const toMessage = (row: RawMessageRow): MessageRow => ({
    chat: row.chat,
    id: row.id,
    fromMe: row.from_me === 1,
    ...(row.author === null ? {} : { author: row.author }),
    ...(row.author_name === null ? {} : { authorName: row.author_name }),
    text: row.text,
    ts: row.ts,
    ...(row.raw === null ? {} : { raw: row.raw }),
});

const addMessages = (db: StoreDb, messages: readonly StoredMessage[]): void => {
    if (messages.length === 0) {
        return;
    }
    const touched = new Set<string>();
    db.transaction(() => {
        for (const message of messages) {
            const chat = bareJid(message.chat);
            if (ignoredChat(chat) || message.id === "") {
                continue;
            }
            // First write wins: a live message and the same one replayed by a later history sync are one message.
            db.run(
                `INSERT OR IGNORE INTO messages (chat, id, from_me, author, author_name, text, ts, raw)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                chat,
                message.id,
                message.fromMe ? 1 : 0,
                message.author ?? null,
                message.authorName ?? null,
                message.text,
                message.ts,
                message.raw ?? null,
            );
            upsertChat(db, chat, null, message.ts);
            touched.add(chat);
        }
        for (const chat of touched) {
            db.run(
                `DELETE FROM messages WHERE chat = ? AND rowid NOT IN (
                    SELECT rowid FROM messages WHERE chat = ? ORDER BY ts DESC, rowid DESC LIMIT ?)`,
                chat,
                chat,
                MESSAGES_PER_CHAT,
            );
        }
    });
};

const recent = (db: StoreDb, chat: string, limit: number, beforeTs?: number): MessageRow[] => {
    const rows =
        beforeTs === undefined
            ? db.all<RawMessageRow>("SELECT * FROM messages WHERE chat = ? ORDER BY ts DESC, rowid DESC LIMIT ?", bareJid(chat), limit)
            : db.all<RawMessageRow>(
                  "SELECT * FROM messages WHERE chat = ? AND ts < ? ORDER BY ts DESC, rowid DESC LIMIT ?",
                  bareJid(chat),
                  beforeTs,
                  limit,
              );
    return rows.toReversed().map(toMessage);
};

export const createMessageLog = (db: StoreDb): MessageLog => {
    const one = (row: RawMessageRow | undefined): MessageRow | undefined => (row === undefined ? undefined : toMessage(row));
    return {
        addMessages: (messages) => addMessages(db, messages),
        editMessage: (chat, id, text) => db.run("UPDATE messages SET text = ? WHERE chat = ? AND id = ?", text, bareJid(chat), id),
        deleteMessage: (chat, id) => db.run("UPDATE messages SET text = '[deleted]', raw = NULL WHERE chat = ? AND id = ?", bareJid(chat), id),
        recent: (chat, limit, beforeTs) => recent(db, chat, limit, beforeTs),
        oldest: (chat) => one(db.first("SELECT * FROM messages WHERE chat = ? ORDER BY ts ASC, rowid ASC LIMIT 1", bareJid(chat))),
        countIn: (chat) => db.first<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE chat = ?", bareJid(chat))?.n ?? 0,
        message: (id, chat) =>
            one(
                chat === undefined
                    ? db.first("SELECT * FROM messages WHERE id = ? ORDER BY ts DESC LIMIT 1", id)
                    : db.first("SELECT * FROM messages WHERE id = ? AND chat = ?", id, bareJid(chat)),
            ),
    };
};
