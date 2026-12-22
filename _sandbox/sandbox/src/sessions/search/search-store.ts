import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { immediateTransaction, IN_MEMORY, openSqlite } from "@intentic/base/sqlite";
import { indexOfTerm, type MatchSnippet, type Speaker } from "@intentic/sandbox-contract/schemas/agent-search";
import type { FoundLine, SearchIndexMetrics, SearchKind } from "./search-index.js";
import type { LineVia, SpokenLine } from "./transcript-search.js";

// The phrase index's SQLite connection and its SQL, synchronous by nature, so it runs only inside the index's worker
// thread (search-index-worker.ts). A pure cache: a schema bump deletes and rebuilds it from the records. Trigram
// tokenizer for substring matching; a JS-folded column covers full Unicode where sqlite's own folding is ASCII-only.

// Bump on any change to the tables or how lines are extracted/folded; a mismatch deletes the file and rebuilds.
// 2: deeds (tool calls, question cards, notices, runs) beside speech, in the `via` column.
// 3: said_rows, so forgetting a source finds its lines by key instead of scanning every line said.
// 4: detail=none, which halves the file.
const SCHEMA_VERSION = "4";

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

// Snippet width: wide enough for the sentence around a hit, short enough to fit the card.
const SNIPPET_CHARS = 120;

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
    // One row per source: the oldest user line, else the agent's, else (with `deeds`) a question card, a tool call, a
    // notice or a run, in that order; folds `needle` to match the ingest fold.
    readonly search: (needle: string, kind: SearchKind, caseSensitive: boolean, deeds?: boolean) => Map<string, FoundLine>;
    readonly metrics: () => SearchIndexMetrics;
    readonly close: () => void;
}

// The card's window centered on the hit, then clamped to the text's ends, so a match near an edge keeps full context
// instead of a padded, empty ellipsis.
const windowed = (text: string, at: number, length: number): string => {
    if (text.length <= SNIPPET_CHARS) {
        return text;
    }
    const centred = Math.round(at + length / 2 - SNIPPET_CHARS / 2);
    const start = Math.max(0, Math.min(text.length - SNIPPET_CHARS, centred));
    const end = start + SNIPPET_CHARS;
    return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
};

// Never escaped: sqlite offers fts5 only a two-argument LIKE, so an ESCAPE clause turns the trigram index into a scan.
// The needle's spaces at either end are left to the re-check below: a line's own ends read as a space
// (agent-search.ts), which a LIKE over the bare column cannot say.
const likePattern = (folded: string): string => `%${folded.trim()}%`;

// A typed `%` or `_` only widens the LIKE, and a space at either end is a test the LIKE left out; this literal re-check,
// over the line with a space either side, narrows it back, empty (always true) when neither is typed.
const literalNeedle = (folded: string): string => (/[%_]/u.test(folded) || folded !== folded.trim() ? folded : "");

// Oldest user line per source, else oldest agent's, else a deed by the rank below, via a partition ordered by that rank
// then rowid. Binds: kind, likePattern, literalNeedle, then the raw needle when case-sensitive or "" when not, since
// `instr(x, '')` is always 1, then 1 to admit deeds or 0 for speech only.
export const SEARCH_SQL = `
    SELECT key, speaker, via, text FROM (
        SELECT key, speaker, via, text,
            row_number() OVER (
                PARTITION BY key
                ORDER BY CASE
                    WHEN via = '' AND speaker = 'user' THEN 0
                    WHEN via = '' THEN 1
                    WHEN via = 'asked' THEN 2
                    WHEN via = 'ran' THEN 3
                    WHEN via = 'notice' THEN 4
                    ELSE 5
                END, rowid
            ) AS rn
        FROM said
        WHERE kind = ? AND fold LIKE ? AND instr(' ' || fold || ' ', ?) > 0 AND instr(' ' || text || ' ', ?) > 0 AND (? OR via = '')
    ) WHERE rn = 1
`;

// A source's lines by rowid, which fts5 answers as one lookup each; binds the key.
export const FORGET_SQL = "DELETE FROM said WHERE rowid IN (SELECT line FROM said_rows WHERE key = ?)";

const isSpeaker = (value: unknown): value is Speaker => value === "user" || value === "agent";

const VIAS: ReadonlySet<string> = new Set<LineVia>(["ran", "asked", "notice", "run"]);
const isVia = (value: unknown): value is LineVia => typeof value === "string" && VIAS.has(value);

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
    const query = db.prepare(SEARCH_SQL);

    const insert = (key: string, kind: SearchKind, lines: readonly SpokenLine[]): void => {
        for (const line of lines) {
            const { lastInsertRowid } = insertLine.run(key, kind, line.speaker, line.via ?? "", line.text, line.text.toLowerCase());
            insertRow.run(key, lastInsertRowid);
        }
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
            const folded = needle.toLowerCase();
            const rows = query.all(kind, likePattern(folded), literalNeedle(folded), caseSensitive ? needle : "", deeds ? 1 : 0) as {
                key: string;
                speaker: string;
                via: string;
                text: string;
            }[];
            const found = new Map<string, FoundLine>();
            for (const row of rows) {
                if (!isSpeaker(row.speaker)) {
                    continue;
                }
                // Recomputed here, not from sqlite's instr, since that answers in bytes and a slice needs UTF-16 code
                // units.
                const at = indexOfTerm(caseSensitive ? row.text : row.text.toLowerCase(), caseSensitive ? needle : folded);
                const snippet: MatchSnippet = { text: windowed(row.text, at === -1 ? 0 : at, needle.length), speaker: row.speaker };
                found.set(row.key, isVia(row.via) ? { ...snippet, via: row.via } : snippet);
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
