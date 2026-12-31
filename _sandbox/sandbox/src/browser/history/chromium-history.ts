import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { undefinedIfMissing } from "@intentic/base/errors";
import { siblingModule, workerCalls } from "@intentic/base/worker-calls";
import type { RecentVisit, SeedPage, SeedTerm } from "./browsing-index.js";

// What Chromium itself recorded in a persistent profile (`<profile>/Default/History`), read once to seed that profile's
// index (browsing-store.ts): the person's own window kept a history before this index existed, and keeps one in parallel.
//
// Never opened in place. Chromium holds the database open while it runs, and keeps it in WAL mode, so its newest writes
// sit in `History-wal` beside it until a checkpoint: the file and its log are copied to a scratch directory together,
// the copy is opened on a worker thread (which replays the log without stalling the daemon's event loop), and the
// scratch is removed. Nothing is ever written to the profile.

// Chromium's clock: microseconds since 1601-01-01. Divided in SQL, since the raw value is past a double's exact range.
const EPOCH_DELTA_MS = 11_644_473_600_000;
const MS = `/ 1000 - ${EPOCH_DELTA_MS}`;

// The low byte of a visit's transition is its core type (ui::PageTransition).
const TYPED = 1;
const AUTO_SUBFRAME = 3;
const MANUAL_SUBFRAME = 4;
const GENERATED = 5;
const RELOAD = 8;
const KEYWORD = 9;
const KEYWORD_GENERATED = 10;
// Qualifier on a visit that redirected onward: the page passed through, not one the person stopped at.
const CHAIN_END = 0x20000000;
const REDIRECT = 0xc0000000;

const RECENT_PER_PAGE = 10;
// How many pages and visits to take in at most: the index keeps fewer than this anyway.
const PAGE_LIMIT = 20_000;
const VISIT_LIMIT = 200_000;
const TERM_LIMIT = 1000;

export interface ChromiumHistory {
    readonly pages: readonly SeedPage[];
    readonly terms: readonly SeedTerm[];
}

export interface ChromiumHistoryAsk {
    readonly path: string;
}

type SqliteRow = Record<string, SQLOutputValue>;

interface RawUrlRow {
    readonly id: number;
    readonly url: string;
    readonly title: string | null;
    readonly visits: number;
    readonly typed: number;
    readonly last: number;
}

interface RawVisitRow {
    readonly page: number;
    readonly at: number;
    readonly transition: number;
}

interface RawTermRow {
    readonly term: string;
    readonly last: number;
}

const isUrlRow = (row: SqliteRow): row is SqliteRow & RawUrlRow =>
    typeof row["id"] === "number" &&
    typeof row["url"] === "string" &&
    (row["title"] === null || typeof row["title"] === "string") &&
    typeof row["visits"] === "number" &&
    typeof row["typed"] === "number" &&
    typeof row["last"] === "number";

const isVisitRow = (row: SqliteRow): row is SqliteRow & RawVisitRow =>
    typeof row["page"] === "number" && typeof row["at"] === "number" && typeof row["transition"] === "number";

const isTermRow = (row: SqliteRow): row is SqliteRow & RawTermRow =>
    typeof row["term"] === "string" && typeof row["last"] === "number";

const typedCore = (transition: number): boolean => {
    const core = transition & 0xff;
    return core === TYPED || core === GENERATED || core === KEYWORD || core === KEYWORD_GENERATED;
};

/** Reads a copied Chromium History SQLite database; runs on a worker thread (chromium-history-worker.ts). */
export const readChromiumHistoryCopy = (path: string): ChromiumHistory => {
    const db = new DatabaseSync(path);
    try {
        const rawUrls = db
            .prepare(
                `SELECT id, url, title, visit_count AS visits, typed_count AS typed, last_visit_time ${MS} AS last
                 FROM urls WHERE hidden = 0 ORDER BY last_visit_time DESC LIMIT ?`,
            )
            .all(PAGE_LIMIT);
        interface UrlRow {
            readonly id: number;
            readonly url: string;
            readonly title: string | undefined;
            readonly visits: number;
            readonly typed: number;
            readonly last: number;
        }
        const urls: UrlRow[] = [];
        const urlIds = new Set<number>();
        for (const row of rawUrls) {
            if (!isUrlRow(row)) {
                continue;
            }
            urlIds.add(row.id);
            urls.push({
                id: row.id,
                url: row.url,
                title: row.title === null || row.title === "" ? undefined : row.title,
                visits: row.visits,
                typed: row.typed,
                last: Math.max(0, row.last),
            });
        }

        // Filter reloads, subframes and pass-through redirect hops inside SQLite before crossing N-API.
        const rawVisits = db
            .prepare(
                `WITH latest AS (
                     SELECT url AS page, visit_time ${MS} AS at, transition
                     FROM visits
                     ORDER BY visit_time DESC
                     LIMIT ?
                 )
                 SELECT page, at, transition
                 FROM latest
                 WHERE (transition & 255) NOT IN (${AUTO_SUBFRAME}, ${MANUAL_SUBFRAME}, ${RELOAD})
                   AND ((transition & ${REDIRECT}) = 0 OR (transition & ${CHAIN_END}) != 0)`,
            )
            .all(VISIT_LIMIT);
        const recent = new Map<number, RecentVisit[]>();
        for (const row of rawVisits) {
            if (!isVisitRow(row) || !urlIds.has(row.page)) {
                continue;
            }
            let list = recent.get(row.page);
            if (list === undefined) {
                list = [];
                recent.set(row.page, list);
            }
            if (list.length < RECENT_PER_PAGE) {
                list.push(typedCore(row.transition) ? { at: row.at, typed: true } : { at: row.at });
            }
        }

        const pages: SeedPage[] = urls.map((row) => ({
            url: row.url,
            title: row.title,
            visits: row.visits,
            typed: row.typed,
            last: row.last,
            recent: recent.get(row.id) ?? [],
        }));

        const rawTerms = db
            .prepare(
                `SELECT k.term AS term, MAX(u.last_visit_time) ${MS} AS last
                 FROM keyword_search_terms k JOIN urls u ON u.id = k.url_id
                 GROUP BY k.term ORDER BY last DESC LIMIT ?`,
            )
            .all(TERM_LIMIT);
        const terms: SeedTerm[] = [];
        for (const row of rawTerms) {
            if (isTermRow(row)) {
                terms.push({ term: row.term, last: Math.max(0, row.last) });
            }
        }
        return { pages, terms };
    } finally {
        db.close();
    }
};

// One-time seed runs off the daemon's event loop, then terminates its worker so no idle thread memory stays behind.
const readCopyOffLoop = async (path: string): Promise<ChromiumHistory> => {
    const worker = workerCalls<ChromiumHistoryAsk>(siblingModule(import.meta, "chromium-history-worker"), undefined);
    try {
        return await worker.call<ChromiumHistory>({ path });
    } finally {
        await worker.close();
    }
};

/**
 * Chromium's history of the profile at `profileDir`, read from a copy; undefined when the profile has none (never
 * browsed, or not a persistent profile at all).
 */
export const readChromiumHistory = async (profileDir: string, scratch: string = tmpdir()): Promise<ChromiumHistory | undefined> => {
    const source = join(profileDir, "Default", "History");
    const dir = await mkdtemp(join(scratch, "intentic-history-"));
    try {
        const copy = join(dir, "History");
        const copied = await copyFile(source, copy)
            .then(() => true)
            .catch(undefinedIfMissing);
        if (copied === undefined) {
            return undefined;
        }
        // The log and its rollback twin travel with the file, or the copy is missing whatever Chromium wrote last.
        await Promise.all(["-wal", "-journal"].map((suffix) => copyFile(`${source}${suffix}`, `${copy}${suffix}`).catch(undefinedIfMissing)));
        return await readCopyOffLoop(copy);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
};
