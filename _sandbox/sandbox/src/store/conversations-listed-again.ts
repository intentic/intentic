import { existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isSqliteDamage, openSqlite } from "@intentic/base/sqlite";
import type { Logger } from "pino";
import { conversationsRoot, conversationUnit, quarantineRoot } from "./conversation-units.js";
import { columnsOf, type ConversationsDb, conversationsDbPath, damageIn } from "./conversations-db.js";
import { damagedAside, setAside } from "./memory/kept-file.js";

// THE CONVERSATIONS A FULL DISK TOOK OFF THE LIST (2026-12-31). From 2026-09-28 until then a boot that could not open the
// conversation database for want of room renamed it `conversations.db.corrupt-<ms>` and went on with an empty one
// (conversations-db-recovery.ts). Every row is still in that file, so the first boot of a build that knows better lists
// them again. Each such file is looked at once: afterwards it is in the trash, or, where it turns out to be damaged after
// all, beside the database as `.damaged-<ms>`, which is what a file set aside is called since.
//
// A conversation comes back when files of its own are still on the volume. One without any was deleted by its owner after
// the database had been copied, or its files are gone for good, and an empty conversation helps nobody. The files may have
// been moved meanwhile, by the sweeps that clear away what no conversation owns; they are moved back.

const LOST = /^conversations\.db\.corrupt-(\d+)$/u;

// What comes back of a conversation. Not its turn in flight, its watches or an automation's fires: those were about to do
// something on a day that has passed.
const TABLES = [
    ["conversation", "id"],
    ["conversation_repo", "conversation_id"],
    ["checkpoint", "conversation_id"],
] as const;

export interface ListedAgainDeps {
    readonly historyRoot: string;
    readonly db: Pick<ConversationsDb, "db" | "transaction">;
    // The stored record, with nothing in it that would start by itself (conversations/registry/agents-store.ts).
    readonly settled: (record: string) => string;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now: () => number;
}

// allow(daemon-sync-io): boot opens the database before anything is served, and this reads and moves what belongs to it.
const namesIn = (dir: string): readonly string[] => (existsSync(dir) ? readdirSync(dir) : []);

// The newest of the entries the sweeps set aside for a conversation, each named `<name>` or `<name><separator><ms>`.
const newestOf = (names: readonly string[], name: string, separator: string): string | undefined =>
    names
        .filter((entry) => entry === name || (entry.startsWith(`${name}${separator}`) && /^\d+$/u.test(entry.slice(name.length + separator.length))))
        .toSorted((a, b) => a.length - b.length || a.localeCompare(b))
        .at(-1);

// Where a conversation's own files and its checkout stand, or stood before a sweep moved them.
const placesOf = (historyRoot: string) => {
    const trash = join(historyRoot, "trash");
    const worktrees = join(historyRoot, "worktrees");
    const standing = new Set(namesIn(conversationsRoot(historyRoot)));
    const quarantined = namesIn(quarantineRoot(historyRoot));
    const trashed = namesIn(trash);
    const checkouts = new Set(namesIn(worktrees));
    const moved = (names: readonly string[], from: string, name: string, separator: string, to: string): (() => void) | undefined => {
        const entry = newestOf(names, name, separator);
        return entry === undefined
            ? undefined
            : () => {
                  // allow(daemon-sync-io): as above.
                  mkdirSync(dirname(to), { recursive: true });
                  // allow(daemon-sync-io): as above.
                  renameSync(join(from, entry), to);
              };
    };
    return {
        // Puts the conversation's files where they belong; undefined where it has none.
        filesBack: (id: string): (() => void) | undefined =>
            standing.has(id) ? () => undefined : moved(quarantined, quarantineRoot(historyRoot), id, ".", conversationUnit(historyRoot, id)),
        // A checkout whose repository no longer knows it is made again from its branch (worktrees/worktrees.ts).
        checkoutBack: (id: string): (() => void) | undefined => (checkouts.has(id) ? undefined : moved(trashed, trash, `${id}-checkout`, "-", join(worktrees, id))),
    };
};

const idsIn = (db: DatabaseSync): readonly string[] => db.prepare("SELECT id FROM conversation ORDER BY rowid").all().map((row) => String(row["id"]));

const copyRows = ({ db, settled }: Pick<ListedAgainDeps, "db" | "settled">, lost: DatabaseSync, ids: readonly string[]): void =>
    db.transaction(() => {
        for (const [table, key] of TABLES) {
            // A file from an older build has the columns of its day.
            const there = new Set(columnsOf(lost, table));
            const shared = columnsOf(db.db, table).filter((name) => there.has(name));
            const names = shared.map((name) => `"${name}"`).join(", ");
            const read = lost.prepare(`SELECT ${names} FROM ${table} WHERE ${key} = ? ORDER BY rowid`);
            const insert = db.db.prepare(`INSERT INTO ${table} (${names}) VALUES (${shared.map(() => "?").join(", ")})`);
            for (const id of ids) {
                for (const row of read.all(id)) {
                    insert.run(...shared.map((name) => (name === "record" ? settled(String(row[name])) : (row[name] ?? null))));
                }
            }
        }
    });

// The set-aside file, open, or that it is damaged after all: by SQLite's check, or too much for it to be opened.
const opened = (file: string): DatabaseSync | "damaged" => {
    let lost: DatabaseSync | undefined;
    try {
        lost = openSqlite(file, { readOnly: true });
        if (damageIn(lost) === undefined) {
            return lost;
        }
    } catch (error) {
        if (!isSqliteDamage(error)) {
            lost?.close();
            throw error;
        }
    }
    lost?.close();
    return "damaged";
};

const listAgain = (deps: ListedAgainDeps, file: string): { readonly back: readonly string[]; readonly without: number } | "damaged" => {
    const lost = opened(file);
    if (lost === "damaged") {
        return lost;
    }
    try {
        const listed = new Set(idsIn(deps.db.db));
        const missing = idsIn(lost).filter((id) => !listed.has(id));
        const places = placesOf(deps.historyRoot);
        const back = missing.filter((id) => {
            const filesBack = places.filesBack(id);
            filesBack?.();
            return filesBack !== undefined;
        });
        for (const id of back) {
            places.checkoutBack(id)?.();
        }
        // The files first: a boot that dies in between finds them in place and lists their conversations the next time,
        // where rows without their files would have been taken for settled.
        copyRows(deps, lost, back);
        // On the disk before the only other copy of them is thrown away.
        deps.db.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        return { back, without: missing.length - back.length };
    } finally {
        lost.close();
    }
};

/**
 * Lists again what older builds took off the list, and answers which conversations. Never throws: a file that cannot be
 * read now, on a disk that is still full, is looked at by the next boot.
 */
export const listLostConversations = (deps: ListedAgainDeps): readonly string[] => {
    const { historyRoot, logger, now } = deps;
    const listed: string[] = [];
    // The newest first: a conversation lost twice comes back as it was last.
    const lost = namesIn(historyRoot)
        .flatMap((name) => LOST.exec(name)?.[1] ?? [])
        .toSorted((a, b) => Number(b) - Number(a));
    for (const at of lost) {
        const file = `${conversationsDbPath(historyRoot)}.corrupt-${at}`;
        try {
            const found = listAgain(deps, file);
            if (found === "damaged") {
                setAside(file, damagedAside(conversationsDbPath(historyRoot), Number(at)));
                continue;
            }
            listed.push(...found.back);
            // Emptied by age like the rest of it (system/resources/storage/trash-sweep.ts).
            const trash = join(historyRoot, "trash");
            // allow(daemon-sync-io): as above.
            mkdirSync(trash, { recursive: true });
            setAside(file, join(trash, `conversations.db-${String(now())}`));
            logger.info(
                { file: basename(file), listed: found.back.length, withoutFiles: found.without },
                "conversations: a database an earlier version had set aside was sound, so its conversations are listed again",
            );
        } catch (error) {
            logger.warn({ err: error, file: basename(file) }, "conversations: a database an earlier version set aside could not be read, the next start looks again");
        }
    }
    return listed;
};
