import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { immediateTransaction, IN_MEMORY, openSqlite } from "@intentic/base/sqlite";
import { indexedLine, matchOf, opensOnWord, quoteOf, wordsApart } from "@intentic/sandbox-contract/schemas/agent-search";
import type { SearchAnswer, SearchIndexMetrics, SearchKind } from "./search-index.js";
import { type LineVia, speakerOf, type SpokenLine } from "./transcript-search.js";

// The phrase index's SQLite connection and its SQL, synchronous by nature, so it runs only inside the index's worker
// thread (search-index-worker.ts). A pure cache: a schema bump deletes and rebuilds it from the records. Trigram
// tokenizer for substring matching, over each line as its words alone (agent-search.ts `indexedLine`), folded in JS since
// sqlite's own folding is ASCII-only.
//
// A SEARCH IS ANSWERED BY THE INDEX, NEVER BY READING THE LINES IT FINDS. Up to schema 5 the index held which lines had a
// term's letters somewhere, and each of those lines was read back to see whether they stood together, whose it was and
// whether anybody had said it: "sandbox" read 301,000 lines, 21,000 of them speech, for 5,800 cards, and did so twice, once
// for the conversations and once for fifty loose sessions. With the file out of the kernel's memory, as it mostly is, that
// was 2-5 s a keystroke (2026-12-27). So the index says where in a line each letter stands, what was said and what was done
// are indexed apart, and a line's owner and rank are two numbers beside its id: a line's text is read for the quotes a
// screen shows (`quote`), and to settle what the index does not hold.

// Bump on any change to the tables or how lines are extracted/folded; a mismatch deletes the file and rebuilds.
// 2: deeds (tool calls, question cards, notices, runs) beside speech, in the `via` column.
// 3: said_rows, so forgetting a source finds its lines by key instead of scanning every line said.
// 4: detail=none, which halves the file.
// 5: the folded column holds the line's words one space apart, a space at either end, so " ic " is a lookup.
// 6: positions again, speech and deeds each in an index of its own, and the lines' text and owners beside them.
const SCHEMA_VERSION = "6";

// SQLite's own is 4 KB. A common word's entries run to megabytes and the messages quoted are mostly longer than that, so
// with nothing of the file in memory these pages are read in a third of the trips and half the time.
const PAGE_BYTES = 16_384;

// What was said and what was done: an index and the text of its lines each, so a search of speech alone reads no deed.
interface Shelf {
    readonly index: "said" | "done";
    readonly text: "said_text" | "done_text";
}
const SPEECH: Shelf = { index: "said", text: "said_text" };
const DEEDS: Shelf = { index: "done", text: "done_text" };

// Which line of a source is quoted, as each line is kept with it: the user's, else the agent's, else a deed in this order.
const USER = 0;
const AGENT = 1;
const VIAS: readonly LineVia[] = ["asked", "ran", "notice", "run"];
const FIRST_DEED = AGENT + 1;
// A note the sandbox put to the agent is no user's line (transcript-search.ts speakerOf), however it was stored.
const rankOf = (line: SpokenLine): number =>
    line.via === undefined ? (speakerOf(line.text, line.speaker) === "user" ? USER : AGENT) : FIRST_DEED + VIAS.indexOf(line.via);
const shelfOf = (rank: number): Shelf => (rank < FIRST_DEED ? SPEECH : DEEDS);

// A line's rank and id as one number, so the least of a source's is the line it is quoted by: the best rank, then the
// oldest. Ids stay under it, and six ranks of it under what a JS number holds exactly.
const RANK_STEP = 2 ** 44;

// How many pieces of an index of one size there are before they are merged into the next. A commit adds a piece, and each
// merge writes what it merges again: at fts5's own four, a rebuild wrote every line four or five times over.
const MERGED_AT = 8;

const shelfDdl = ({ index, text }: Shelf): string => `
CREATE TABLE IF NOT EXISTS ${text} (id INTEGER PRIMARY KEY, text TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS ${index} USING fts5(words, content='', contentless_delete=1, tokenize='trigram');
INSERT INTO ${index}(${index}, rank) VALUES('automerge', ${MERGED_AT});
`;

const DDL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
/* Each indexed source stores the version needed to detect record changes without rereading it: none while its lines are
   still being written, so one cut short is written again. */
CREATE TABLE IF NOT EXISTS source (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    version TEXT,
    lines INTEGER NOT NULL DEFAULT 0
);
/* Whose each line is and how it ranks, by the id its text and its index entry go by. Narrow, since a common word looks up a
   hundred thousand of them. */
CREATE TABLE IF NOT EXISTS line (id INTEGER PRIMARY KEY, source INTEGER NOT NULL, rank INTEGER NOT NULL);
/* What a forget finds a source's lines by. */
CREATE INDEX IF NOT EXISTS line_source ON line(source);
${shelfDdl(SPEECH)}${shelfDdl(DEEDS)}`;

// Some or all of a source's lines, in order. The part that begins it drops what was held of it, and the one that makes it
// whole records the version it is indexed at.
export interface SourcePart {
    readonly key: string;
    readonly begins: boolean;
    readonly lines: readonly SpokenLine[];
    readonly whole?: { readonly version: string; readonly lines: number };
}

export interface SearchStore {
    // Drops a source and its lines, as one transaction.
    readonly forget: (key: string) => void;
    // Writes parts of one or more sources, as one transaction.
    readonly write: (kind: SearchKind, parts: readonly SourcePart[]) => void;
    // Appends a settled turn's lines and bumps its source, as one transaction.
    readonly extend: (key: string, kind: SearchKind, version: string, lines: readonly SpokenLine[]) => void;
    readonly versions: (kind: SearchKind) => Map<string, string>;
    // One row per source of either kind, with how many of its lines matched: the oldest user line, else the agent's, else
    // (with `deeds`) a question card, a tool call, a notice or a run, in that order. A source with the words only apart from
    // each other says so. Oldest quoted line first.
    readonly search: (needle: string, caseSensitive: boolean, deeds?: boolean) => SearchAnswer;
    // The words each of these lines is shown by, empty for one no longer there.
    readonly quote: (needle: string, caseSensitive: boolean, lines: readonly number[]) => readonly string[];
    readonly metrics: () => SearchIndexMetrics;
    readonly close: () => void;
}

// The least a trigram index can look up, and the most of a query it is asked for: a pasted paragraph is found by a part of
// it, and each line that holds the part is read against the whole.
const LEAST_CHARS = 3;
const MOST_CHARS = 64;
const MOST_WORDS = 8;

// A term's words as an indexed line holds them; its own edges decide whether they start or end a word there.
const phraseOf = (words: string, opens: boolean, closes: boolean): string => `${opens ? " " : ""}${indexedLine(words).trim()}${closes ? " " : ""}`;

// One way to read a query: what the index is asked for, none where it holds nothing so short (marks typed alone, "=>", or
// two characters of a script without spaces), and whether a line it names has a test of its own to pass, as written: typed
// punctuation, capitals that count, or a part of the query the index was not asked for.
interface Reading {
    readonly match: string | undefined;
    readonly apart: boolean;
    readonly recheck: boolean;
}

// Nothing in a phrase needs escaping: only letters, digits and spaces are left of what was typed.
const readingOf = (phrases: readonly string[], apart: boolean, recheck: boolean): Reading => {
    const chars = phrases.map((phrase) => [...phrase]);
    const asked = chars
        .filter((phrase) => phrase.length >= LEAST_CHARS)
        .toSorted((a, b) => b.length - a.length)
        .slice(0, MOST_WORDS);
    return {
        match: asked.length === 0 ? undefined : asked.map((phrase) => `"${phrase.slice(0, MOST_CHARS).join("")}"`).join(" AND "),
        apart,
        recheck: recheck || asked.length < phrases.length || asked.some((phrase) => phrase.length > MOST_CHARS),
    };
};

const readingsOf = (term: string, caseSensitive: boolean): readonly Reading[] => {
    const recheck = caseSensitive || indexedLine(term).trim() !== term.trim().toLowerCase();
    const words = wordsApart(term);
    const together = readingOf([phraseOf(term, opensOnWord(term), /\s$/u.test(term))], false, recheck);
    return words.length === 0 ? [together] : [together, readingOf(words.map((word) => phraseOf(word, true, false)), true, recheck)];
};

// Each source of a shelf that holds the phrases, by the line it is quoted by; binds the phrases. CROSS JOIN is the order
// they are read in: the index first, then two numbers of each line it names.
export const matchSql = ({ index }: Shelf): string => `
    SELECT source.key, source.kind, found.best, found.messages FROM (
        SELECT line.source, min(line.rank * ${RANK_STEP} + line.id) AS best, count(*) AS messages
        FROM ${index} CROSS JOIN line ON line.id = ${index}.rowid
        WHERE ${index} MATCH ?
        GROUP BY line.source
    ) AS found JOIN source ON source.id = found.source
`;

// The lines themselves, one row each with its text, where the index cannot tell: the ones it names, or every one there is.
const readSql = ({ index, text }: Shelf, matching: boolean): string => `
    SELECT source.key, source.kind, line.rank * ${RANK_STEP} + line.id AS best, 1 AS messages, ${text}.text
    FROM ${matching ? `${index} CROSS JOIN ${text} ON ${text}.id = ${index}.rowid` : text}
    CROSS JOIN line ON line.id = ${text}.id CROSS JOIN source ON source.id = line.source
    ${matching ? `WHERE ${index} MATCH ?` : ""}
`;

// A source's entries of an index, one lookup each; binds the source's key.
export const forgetSql = (table: string, id: string): string =>
    `DELETE FROM ${table} WHERE ${id} IN (SELECT line.id FROM line WHERE source = (SELECT source.id FROM source WHERE key = ?))`;

// One source's answer to one reading, or one line's toward it.
interface Hit {
    readonly key: string;
    readonly kind: SearchKind;
    readonly best: number;
    readonly messages: number;
}

// `IN_MEMORY` for a store with the same schema and SQL as a real one, so tests exercise the real query.
export const openSearchStore = (dir: string): SearchStore => {
    const memory = dir === IN_MEMORY;
    const path = memory ? IN_MEMORY : join(dir, "said.db");
    // A lost last write under WAL's NORMAL sync just re-indexes one turn.
    let db: DatabaseSync = openSqlite(path, { pageBytes: PAGE_BYTES });
    const stamped = (): string | undefined => {
        try {
            const row = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value?: string } | undefined;
            return row?.value;
        } catch {
            return undefined;
        }
    };
    // An unrecognised schema is not migrated: file and WAL sidecars are deleted, then the backfill refills it.
    if (!memory && stamped() !== SCHEMA_VERSION) {
        db.close();
        for (const suffix of ["", "-wal", "-shm"]) {
            rmSync(`${path}${suffix}`, { force: true });
        }
        db = openSqlite(path, { pageBytes: PAGE_BYTES });
    }
    db.exec(DDL);
    db.prepare("INSERT INTO meta(key, value) VALUES('schema', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SCHEMA_VERSION);

    // FTS5 contentless_delete shadow tables encode segment ids as `(segment << 37) | page`, which crosses
    // Number.MAX_SAFE_INTEGER at segment 65536 (9007336693694464) when automerge runs inside an INSERT/DELETE.
    // Node's StatementSync.run() converts sqlite3_last_insert_rowid() to a JS number and throws unless BigInts are
    // enabled on the statement (none of these statements use the returned lastInsertRowid).
    const bigIntStmt = (sql: string) => {
        const stmt = db.prepare(sql);
        stmt.setReadBigInts(true);
        return stmt;
    };
    const openSource = db.prepare("INSERT INTO source(key, kind) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET kind = excluded.kind RETURNING id");
    const insertLine = db.prepare("INSERT INTO line(source, rank) VALUES(?, ?)");
    const shelves = (deeds: boolean): readonly Shelf[] => (deeds ? [SPEECH, DEEDS] : [SPEECH]);
    const writes = new Map(
        shelves(true).map((shelf) => [
            shelf,
            {
                text: bigIntStmt(`INSERT INTO ${shelf.text}(id, text) VALUES(?, ?)`),
                index: bigIntStmt(`INSERT INTO ${shelf.index}(rowid, words) VALUES(?, ?)`),
            },
        ]),
    );
    const forgets = [
        ...shelves(true).flatMap(({ index, text }) => [forgetSql(index, "rowid"), forgetSql(text, "id")]),
        "DELETE FROM line WHERE source = (SELECT id FROM source WHERE key = ?)",
        "DELETE FROM source WHERE key = ?",
    ].map(bigIntStmt);
    const stampSource = bigIntStmt(`
        INSERT INTO source(key, kind, version, lines) VALUES(?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, version = excluded.version, lines = excluded.lines
    `);
    const listVersions = db.prepare("SELECT key, version FROM source WHERE kind = ? AND version IS NOT NULL");
    const versionOf = db.prepare("SELECT version, lines FROM source WHERE key = ?");
    const countSources = db.prepare("SELECT kind, count(*) AS sources, sum(lines) AS lines FROM source WHERE version IS NOT NULL GROUP BY kind");
    const readText = new Map(shelves(true).map((shelf) => [shelf, db.prepare(`SELECT text FROM ${shelf.text} WHERE id = ?`)]));

    const insert = (key: string, kind: SearchKind, lines: readonly SpokenLine[]): void => {
        const { id: source } = openSource.get(key, kind) as { id: number };
        for (const line of lines) {
            const rank = rankOf(line);
            const { lastInsertRowid } = insertLine.run(source, rank);
            const shelf = writes.get(shelfOf(rank));
            shelf?.text.run(lastInsertRowid, line.text);
            shelf?.index.run(lastInsertRowid, indexedLine(line.text));
        }
    };

    const forget = (key: string): void => {
        for (const statement of forgets) {
            statement.run(key);
        }
    };

    // The line each source is quoted by under one reading of the query, with how many of its lines matched.
    const bestLines = (needle: string, { match, apart, recheck }: Reading, caseSensitive: boolean, deeds: boolean): Iterable<Hit> => {
        const best = new Map<string, Hit>();
        const take = (hit: Hit): void => {
            const held = best.get(hit.key);
            best.set(hit.key, held === undefined ? hit : { ...held, best: Math.min(held.best, hit.best), messages: held.messages + hit.messages });
        };
        const bound = match === undefined ? [] : [match];
        for (const shelf of shelves(deeds)) {
            if (match !== undefined && !recheck) {
                (db.prepare(matchSql(shelf)).all(match) as unknown as Hit[]).forEach(take);
                continue;
            }
            const lines = db.prepare(readSql(shelf, match !== undefined)).iterate(...bound) as unknown as Iterable<Hit & { readonly text: string }>;
            for (const { text, ...hit } of lines) {
                if (matchOf(text, needle, caseSensitive) === (apart ? "apart" : "together")) {
                    take(hit);
                }
            }
        }
        return best.values();
    };

    return {
        forget: (key) => immediateTransaction(db, () => forget(key)),
        write: (kind, parts) =>
            immediateTransaction(db, () => {
                for (const { key, begins, lines, whole } of parts) {
                    if (begins) {
                        forget(key);
                    }
                    insert(key, kind, lines);
                    if (whole !== undefined) {
                        stampSource.run(key, kind, whole.version, whole.lines);
                    }
                }
            }),
        extend: (key, kind, version, lines) =>
            immediateTransaction(db, () => {
                const held = versionOf.get(key) as { version: string | null; lines: number } | undefined;
                insert(key, kind, lines);
                // One whose own lines never all landed stays without a version: these are not the whole of it either.
                if (held === undefined || held.version !== null) {
                    stampSource.run(key, kind, version, (held?.lines ?? 0) + lines.length);
                }
            }),
        versions: (kind) => {
            const rows = listVersions.all(kind) as { key: string; version: string }[];
            return new Map(rows.map((row) => [row.key, row.version]));
        },
        search: (needle, caseSensitive, deeds = false) => {
            const hits = new Map<string, Hit & { readonly apart: boolean }>();
            for (const reading of readingsOf(needle, caseSensitive)) {
                for (const hit of bestLines(needle, reading, caseSensitive, deeds)) {
                    if (!hits.has(hit.key)) {
                        hits.set(hit.key, { ...hit, apart: reading.apart });
                    }
                }
            }
            const found: SearchAnswer = { conversation: new Map(), session: new Map() };
            for (const { key, kind, best, messages, apart } of [...hits.values()].toSorted((a, b) => (a.best % RANK_STEP) - (b.best % RANK_STEP))) {
                const rank = Math.floor(best / RANK_STEP);
                const via = VIAS[rank - FIRST_DEED];
                found[kind].set(key, {
                    line: best,
                    speaker: rank === USER ? "user" : "agent",
                    messages,
                    ...(apart ? { apart: true as const } : {}),
                    ...(via === undefined ? {} : { via }),
                });
            }
            return found;
        },
        quote: (needle, caseSensitive, lines) =>
            lines.map((line) => {
                const row = readText.get(shelfOf(Math.floor(line / RANK_STEP)))?.get(line % RANK_STEP) as { text: string } | undefined;
                return row === undefined ? "" : quoteOf(row.text, needle, caseSensitive);
            }),
        metrics: () => {
            const rows = countSources.all() as { kind: string; sources: number; lines: number }[];
            const of = (kind: SearchKind): { sources: number; lines: number } => rows.find((row) => row.kind === kind) ?? { sources: 0, lines: 0 };
            return {
                conversations: of("conversation").sources,
                sessions: of("session").sources,
                lines: rows.reduce((total, row) => total + row.lines, 0),
            };
        },
        close: () => db.close(),
    };
};
