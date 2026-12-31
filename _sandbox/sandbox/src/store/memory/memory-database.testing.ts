import { writeSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { type ConversationsDb, conversationsInMemory, openConversationsDb } from "../conversations-db.js";
import type { MemoryDatabaseOptions } from "./memory-database.js";

/** Keeps what a database says of its store thread and its disk, a line per call: its level, then its words. */
export const heard = (lines: string[] = []): { readonly lines: string[]; readonly logger: MemoryDatabaseOptions["logger"] } => {
    const line =
        (level: string) =>
        (_about: unknown, words?: string): void =>
            void lines.push(`${level}: ${words ?? ""}`);
    return { lines, logger: { info: line("info"), warn: line("warn"), error: line("error") } as unknown as MemoryDatabaseOptions["logger"] };
};

/** The conversation database at `path`, held in memory with its store thread, as the daemon opens it where that part is on. */
export const heldInMemory = (path: string, options: Partial<MemoryDatabaseOptions> = {}): ConversationsDb =>
    conversationsInMemory(openConversationsDb(path), { logger: heard().logger, ...options });

/** One message's worth of writes in one transaction, across a parent and its child tables. */
export const writeOne = (db: ConversationsDb, n: number, bytes = 200): void =>
    db.transaction(() => {
        db.db.prepare("INSERT INTO conversation(id, record) VALUES (?, ?)").run(`c${n}`, JSON.stringify({ n, filler: "x".repeat(bytes) }));
        db.db.prepare("INSERT INTO conversation_repo(conversation_id, position, repo, base) VALUES (?, 0, 'root', ?)").run(`c${n}`, `base-${n}`);
        db.db.prepare("INSERT INTO turn_journal(conversation_id, started_at, attempts, turn) VALUES (?, ?, 0, '{}')").run(`c${n}`, n);
    });

/* Run as a program: writes to the database at argv[2] until it is killed, and says each number once `flushed` acknowledged
   it, as the daemon answers somebody. Several writers at once, so acknowledgements overlap as requests do. `exit` as argv[3]
   ends the process after that many writes instead, without waiting for any of them. */
if (import.meta.main) {
    const [, , path, exitAfter] = process.argv;
    const db = heldInMemory(path ?? "");
    let next = 0;
    const writer = async (): Promise<void> => {
        for (;;) {
            const n = next;
            next += 1;
            writeOne(db, n);
            if (exitAfter !== undefined && next >= Number(exitAfter)) {
                process.exit(0);
            }
            if (exitAfter === undefined) {
                await db.flushed();
                writeSync(1, `${n}\n`);
            }
            await setImmediate();
        }
    };
    await Promise.all(Array.from({ length: 8 }, writer));
}
