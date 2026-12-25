import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { immediateTransaction, IN_MEMORY, openSqlite } from "@intentic/base/sqlite";
import { indexedLine, matchOf, opensOnWord, quoteOf, type Speaker, wordsApart } from "@intentic/sandbox-contract/schemas/agent-search";
import type { FoundLine, SearchIndexMetrics, SearchKind } from "./search-index.js";
import { type LineVia, speakerOf, type SpokenLine } from "./transcript-search.js";

// The phrase index's SQLite connection and its SQL, synchronous by nature, so it runs only inside the index's worker
// thread (search-index-worker.ts). A pure cache: a schema bump deletes and rebuilds it from the records. Trigram
// tokenizer for substring matching, over each line as its words alone (agent-search.ts `indexedLine`), folded in JS since
// sqlite's own folding is ASCII-only.

// Bump on any change to the tables or how lines are extracted/folded; a mismatch deletes the file and rebuilds.
// 2: deeds (tool calls, question cards, notices, runs) beside speech, in the `via` column.
// 3: said_rows, so forgetting a source finds its lines by key instead of scanning every line said.
// 4: detail=none, which halves the file.
// 5: the folded column holds the line's words one space apart, a space at either end, so " ic " is a lookup.
const SCHEMA_VERSION = "5";

const DDL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
/* Each indexed source stores the version needed to detect record changes without rereading it. */
CREATE TABLE IF NOT EXISTS source (
    key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    version TEXT NOT NULL,
    lines INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS source_kind ON source(kind);
/* The lines said and done. The folded column is the only tokenized one, everything else is carried for the answer;
   via is empty for speech and names the deed otherwise. detail=none: which line holds a trigram, not where in it, is all
   the LIKE below asks of the index, and the positions were half the file (1.4 GB for 980,000 lines, 2026-12-22). */
CREATE VIRTUAL TABLE IF NOT EXISTS said USING fts5(
    key UNINDEXED,
    kind UNINDEXED,
    speaker UNINDEXED,
    via UNINDEXED,
    text UNINDEXED,
    fold,
    tokenize='trigram',
    detail='none'
);
/* Which lines each source owns. fts5 indexes only tokenized columns, so "DELETE FROM said WHERE key = ?" read the
   whole table (230-800 MB a forget, and every put forgets first). A side table beats an external-content fts5 over
   an indexed lines table: same rows, same search SQL, and the said table stays the one fts5 keeps consistent. Written
   in the same transaction as the line it names; keyed (key, line) so it is its own index. */
CREATE TABLE IF NOT EXISTS said_rows (
    key TEXT NOT NULL,
    line INTEGER NOT NULL,
    PRIMARY KEY (key, line)
) WITHOUT ROWID;
`;

export interface SearchStore {
    // Drops a source and its lines, as one transaction; a put's first step as well as a purge.
    readonly forget: (key: string) => void;
    // Inserts one batch of a source's lines, as one transaction; the source row is stamped separately, once all landed.
    readonly add: (key: string, kind: SearchKind, lines: readonly SpokenLine[]) => void;
    // Records what a fully indexed source was indexed at.
    readonly stamp: (key: string, kind: SearchKind, version: string, lines: number) => void;
    // Appends a settled turn's lines and bumps its source, as one transaction.
    readonly extend: (key: string, kind: SearchKind, version: string, lines: readonly SpokenLine[]) => void;
    readonly versions: (kind: SearchKind) => Map<string, string>;
    // One row per source, with how many of its lines matched: the oldest user line, else the agent's, else (with `deeds`) a
    // question card, a tool call, a notice or a run, in that order. A source with the words only apart from each other says so.
    readonly search: (needle: string, kind: SearchKind, caseSensitive: boolean, deeds?: boolean) => Map<string, FoundLine>;
    readonly metrics: () => SearchIndexMetrics;
    readonly close: () => void;
}

// A term's words as the folded column would hold them; its own edges decide whether they start or end a word there. Never
// escaped, and nothing to escape: only letters, digits and spaces are left. A pattern under three characters is answered by
// a scan, which only marks typed alone ("=>") and two characters of a script without spaces still ask for.
const likePattern = (words: string, opens: boolean, closes: boolean): string =>
    `%${opens ? " " : ""}${indexedLine(words).trim()}${closes ? " " : ""}%`;

// One way to read a query: the patterns a line must hold, and whether that is the whole test or the line as written has
// one of its own to pass (typed punctuation, capitals that count), which the folded column cannot answer.
interface Reading {
    readonly patterns: readonly string[];
    readonly apart: boolean;
    readonly recheck: boolean;
}

const readingsOf = (term: string, caseSensitive: boolean): readonly Reading[] => {
    const recheck = caseSensitive || indexedLine(term).trim() !== term.trim().toLowerCase();
    const words = wordsApart(term);
    const together = { patterns: [likePattern(term, opensOnWord(term), /\s$/u.test(term))], apart: false, recheck };
    return words.length === 0 ? [together] : [together, { patterns: words.map((word) => likePattern(word, true, false)), apart: true, recheck }];
};

// The lines of a kind that hold every pattern, oldest first, without their text unless it is to be read again: a word half
// the board says is tens of thousands of lines, and only one of each source's is shown. Binds the kind, 1 to admit deeds or
// 0 for speech only, then the patterns. A note the sandbox put to the agent is no user's line (transcript-search.ts
// speakerOf), however it was stored.
export const searchSql = (patterns: number, withText: boolean): string => `
    SELECT rowid AS line, key, via, ${withText ? "text" : "'' AS text"},
        speaker = 'user' AND text NOT LIKE '[sandbox: %' AND text NOT LIKE '[watch %' AS byUser
    FROM said
    WHERE kind = ? AND (? OR via = '')${" AND fold LIKE ?".repeat(patterns)}
    ORDER BY rowid
`;

// Which line of a source is quoted: the user's, else the agent's, else a deed in this order.
const DEED_RANK: Readonly<Record<LineVia, number>> = { asked: 2, ran: 3, notice: 4, run: 5 };
const rankOf = (row: MatchedRow): number => (isVia(row.via) ? DEED_RANK[row.via] : row.byUser === 1 ? 0 : 1);

// A source's lines by rowid, which fts5 answers as one lookup each; binds the key.
export const FORGET_SQL = "DELETE FROM said WHERE rowid IN (SELECT line FROM said_rows WHERE key = ?)";

const isSpeaker = (value: unknown): value is Speaker => value === "user" || value === "agent";

const VIAS: ReadonlySet<string> = new Set<LineVia>(["ran", "asked", "notice", "run"]);
const isVia = (value: unknown): value is LineVia => typeof value === "string" && VIAS.has(value);

// One line `searchSql` answers with, and the line a source is quoted by, with how many of its lines matched.
interface MatchedRow {
    readonly line: number;
    readonly key: string;
    readonly via: string;
    readonly text: string;
    readonly byUser: number;
}
interface Best {
    readonly line: number;
    readonly rank: number;
    readonly messages: number;
}

// What a source's best line says to the card. Undefined for a speaker this build does not know.
interface QuotedRow {
    readonly speaker: string;
    readonly via: string;
    readonly text: string;
}
const foundIn = (
    row: QuotedRow,
    best: Best,
    term: string,
    reading: { readonly caseSensitive: boolean; readonly apart: boolean },
): FoundLine | undefined => {
    if (!isSpeaker(row.speaker)) {
        return undefined;
    }
    return {
        text: quoteOf(row.text, term, reading.caseSensitive),
        speaker: speakerOf(row.text, row.speaker),
        messages: best.messages,
        ...(reading.apart ? { apart: true as const } : {}),
        ...(isVia(row.via) ? { via: row.via } : {}),
    };
};

// `IN_MEMORY` for a store with the same schema and SQL as a real one, so tests exercise the real query.
export const openSearchStore = (dir: string): SearchStore => {
    const memory = dir === IN_MEMORY;
    const path = memory ? IN_MEMORY : join(dir, "said.db");
    // A lost last write under WAL's NORMAL sync just re-indexes one turn.
    let db: DatabaseSync = openSqlite(path);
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
        db = openSqlite(path);
    }
    db.exec(DDL);
    db.prepare("INSERT INTO meta(key, value) VALUES('schema', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SCHEMA_VERSION);

    const insertLine = db.prepare("INSERT INTO said(key, kind, speaker, via, text, fold) VALUES(?, ?, ?, ?, ?, ?)");
    const insertRow = db.prepare("INSERT INTO said_rows(key, line) VALUES(?, ?)");
    const deleteLines = db.prepare(FORGET_SQL);
    const deleteRows = db.prepare("DELETE FROM said_rows WHERE key = ?");
    const deleteSource = db.prepare("DELETE FROM source WHERE key = ?");
    const upsertSource = db.prepare(`
        INSERT INTO source(key, kind, version, lines) VALUES(?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, version = excluded.version, lines = excluded.lines
    `);
    const bumpSource = db.prepare(`
        INSERT INTO source(key, kind, version, lines) VALUES(?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, version = excluded.version, lines = source.lines + excluded.lines
    `);
    const listVersions = db.prepare("SELECT key, version FROM source WHERE kind = ?");
    const countSources = db.prepare("SELECT kind, count(*) AS sources, coalesce(sum(lines), 0) AS lines FROM source GROUP BY kind");
    const readLine = db.prepare("SELECT speaker, via, text FROM said WHERE rowid = ?");

    const insert = (key: string, kind: SearchKind, lines: readonly SpokenLine[]): void => {
        for (const line of lines) {
            const { lastInsertRowid } = insertLine.run(key, kind, line.speaker, line.via ?? "", line.text, indexedLine(line.text));
            insertRow.run(key, lastInsertRowid);
        }
    };

    // The line each source is quoted by under one reading of the query.
    const bestLines = (
        needle: string,
        { patterns, apart, recheck }: Reading,
        { kind, caseSensitive, deeds }: { readonly kind: SearchKind; readonly caseSensitive: boolean; readonly deeds: boolean },
    ): Map<string, Best> => {
        const rows = db.prepare(searchSql(patterns.length, recheck)).iterate(kind, deeds ? 1 : 0, ...patterns) as unknown as Iterable<MatchedRow>;
        const best = new Map<string, Best>();
        for (const row of rows) {
            if (recheck && matchOf(row.text, needle, caseSensitive) !== (apart ? "apart" : "together")) {
                continue;
            }
            const rank = rankOf(row);
            const held = best.get(row.key);
            const messages = (held?.messages ?? 0) + 1;
            best.set(row.key, held !== undefined && held.rank <= rank ? { ...held, messages } : { line: row.line, rank, messages });
        }
        return best;
    };

    return {
        forget: (key) =>
            immediateTransaction(db, () => {
                deleteLines.run(key);
                deleteRows.run(key);
                deleteSource.run(key);
            }),
        add: (key, kind, lines) => immediateTransaction(db, () => insert(key, kind, lines)),
        stamp: (key, kind, version, lines) => void upsertSource.run(key, kind, version, lines),
        extend: (key, kind, version, lines) =>
            immediateTransaction(db, () => {
                insert(key, kind, lines);
                bumpSource.run(key, kind, version, lines.length);
            }),
        versions: (kind) => {
            const rows = listVersions.all(kind) as { key: string; version: string }[];
            return new Map(rows.map((row) => [row.key, row.version]));
        },
        search: (needle, kind, caseSensitive, deeds = false) => {
            const found = new Map<string, FoundLine>();
            for (const { patterns, apart, recheck } of readingsOf(needle, caseSensitive)) {
                for (const [key, best] of bestLines(needle, { patterns, apart, recheck }, { kind, caseSensitive, deeds })) {
                    const row = found.has(key) ? undefined : (readLine.get(best.line) as unknown as QuotedRow | undefined);
                    const line = row === undefined ? undefined : foundIn(row, best, needle, { caseSensitive, apart });
                    if (line !== undefined) {
                        found.set(key, line);
                    }
                }
            }
            return found;
        },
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
