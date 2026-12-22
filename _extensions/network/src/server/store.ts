import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import { z } from "zod";
import { AddSourceSchema, CurateSchema, FeedQuerySchema, ItemSchema, SearchSchema, SourceSchema, type FeedCounts, type FeedPage, type FeedQuery, type Item, type Search, type Source } from "../wire.js";
import { afterClause, type Clause, cursorAfter, KIND_COUNTS, orderClause, scopeClause } from "./feed-query.js";
import { BridgeItemSchema, OriginalSchema, ProofSchema, type BridgeItem, type NetworkRecord, type Proof } from "./records.js";
import { IDENTITY_KEPT_LONGEST_MS, IDENTITY_KEPT_MS } from "./verify/identity-cache.js";
import { NODE3_MIGRATION, NODE4_MIGRATION, NODE_MIGRATION } from "../node/schema.js";
import { FOLLOW3_MIGRATION, FOLLOW4_MIGRATION, FOLLOW_MIGRATION } from "../node/follow/follow-store.js";
import { ROLES4_MIGRATION, ROLES_MIGRATION } from "../node/roles/role-schema.js";

// Each migration once, in order (`PRAGMA user_version` counts them); store.test.ts opens a database at an earlier version.
export const MIGRATIONS = [
    `CREATE TABLE sources (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, address TEXT NOT NULL, label TEXT NOT NULL,
        schemaType TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, createdAt INTEGER NOT NULL,
        lastPollAt INTEGER, nextPollAt INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0,
        lastError TEXT, etag TEXT, lastModified TEXT, UNIQUE(kind, address, schemaType)
    );
    CREATE TABLE items (
        id TEXT PRIMARY KEY, sourceId TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        nativeId TEXT NOT NULL, nativeUrl TEXT, record TEXT NOT NULL, type TEXT NOT NULL, searchText TEXT NOT NULL,
        fetchedAt INTEGER NOT NULL, publishedAt INTEGER, verification TEXT NOT NULL
            CHECK (verification IN ('unsigned', 'signature-valid', 'signature-invalid')),
        verifiedBy TEXT, signingKey TEXT, score REAL, summary TEXT, labels TEXT NOT NULL DEFAULT '[]', curatedAt INTEGER
    );
    CREATE INDEX items_source ON items(sourceId);
    CREATE INDEX items_time ON items(publishedAt, fetchedAt);
    CREATE INDEX items_score ON items(score);`,
    // 2026-11-28: this sandbox's own log (log-store.ts): its signed entries, its checkpoints, and what waits for a yes.
    `CREATE TABLE log_entries (
        seq INTEGER PRIMARY KEY, leaf TEXT NOT NULL, signed TEXT, type TEXT, headline TEXT,
        publishedAt TEXT NOT NULL, tombstoneOf INTEGER, cosigned INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE log_checkpoints (size INTEGER PRIMARY KEY, checkpoint TEXT NOT NULL, signedAt INTEGER NOT NULL);
    CREATE TABLE log_drafts (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('publish', 'withdraw')), digest TEXT NOT NULL,
        record TEXT, target INTEGER, cosign TEXT NOT NULL CHECK (cosign IN ('offered', 'required')),
        createdAt INTEGER NOT NULL, doneSeq INTEGER
    );`,
    // 2026-11-28: other sandboxes this one follows (peers/peer-store.ts): the identity pinned for each, what was verified of
    // its log, a copy of every leaf to catch a rewritten history, and, as a witness, the last checkpoint cosigned per log.
    `CREATE TABLE peers (
        sourceId TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE, address TEXT NOT NULL, host TEXT NOT NULL,
        document TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('ok', 'held', 'equivocation')), problem TEXT,
        checkpoint TEXT, size INTEGER NOT NULL DEFAULT 0, cosigned INTEGER NOT NULL DEFAULT 0, witnessed TEXT NOT NULL DEFAULT '[]',
        catalog TEXT, evidence TEXT, syncedAt INTEGER
    );
    CREATE TABLE peer_entries (
        sourceId TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE, seq INTEGER NOT NULL, leaf TEXT NOT NULL, signed TEXT,
        PRIMARY KEY (sourceId, seq)
    );
    CREATE TABLE witness_state (origin TEXT PRIMARY KEY, size INTEGER NOT NULL, root TEXT NOT NULL, checkpoint TEXT NOT NULL, at INTEGER NOT NULL);`,
    // 2026-11-30: what this store has done once and must not do again (starter.ts: the starter sources were seeded).
    `CREATE TABLE flags (name TEXT PRIMARY KEY, at INTEGER NOT NULL);`,
    // 2026-12-01: every item an envelope (records.ts): its proof as JSON, the source's own signed payload beside it, and
    // the old verification columns kept as a coarse index derived from the proof (`coarseOf`), backfilled here. A source's
    // face (`icon`), and the identity documents the verifiers cache (DIDs, NIP-05 answers): `identity`, `setIdentity`.
    `ALTER TABLE items ADD COLUMN original TEXT;
    ALTER TABLE items ADD COLUMN proof TEXT NOT NULL DEFAULT '{"status":"unsigned","scheme":"https","checks":[]}';
    UPDATE items SET proof = json_object(
        'status', CASE verification WHEN 'signature-valid' THEN 'verified' WHEN 'signature-invalid' THEN 'failed' ELSE 'unsigned' END,
        'scheme', CASE WHEN verification <> 'unsigned' AND verifiedBy IN ('nostr-schnorr', 'atlas-falcon1024', 'atproto-repo', 'intentic-log') THEN verifiedBy ELSE 'https' END,
        'checks', json('[]')
    );
    UPDATE items SET proof = json_set(proof, '$.signer', signingKey) WHERE signingKey IS NOT NULL;
    ALTER TABLE sources ADD COLUMN icon TEXT;
    CREATE TABLE identities (key TEXT PRIMARY KEY, kind TEXT NOT NULL, document TEXT NOT NULL, fetchedAt INTEGER NOT NULL);
    CREATE INDEX items_latest ON items(COALESCE(publishedAt, fetchedAt), id);
    CREATE INDEX items_top ON items(COALESCE(score, 0), COALESCE(publishedAt, fetchedAt), id);`,
    // 2026-12-04: the intentic-network/2 node (node/schema.ts): its own log, the foreign entries it accepted, the reverse
    // index of edges, the words index/search reads, its drafts and the authors it pinned. Its own tables, nothing above.
    NODE_MIGRATION,
    // 2026-12-05: the intentic-network/2 authors this sandbox follows (node/follow/follow-store.ts): the identity pinned for
    // each, the last checkpoint verified, every leaf with its key and entry, and the evidence when one signed two histories.
    FOLLOW_MIGRATION,
    // 2026-12-05: the intentic-network/3 node (node/schema.ts): every author's envelopes it holds, key logs, heads, the
    // index, its drafts, its own author and its outbox. The v2 tables above stay, read-only.
    NODE3_MIGRATION,
    // 2026-12-05: the intentic-network/3 authors this sandbox follows (node/follow/follow-store.ts).
    FOLLOW3_MIGRATION,
    // 2026-12-05: what this sandbox keeps as a shelter, a registry or a guide, and as a client of theirs
    // (node/roles/role-schema.ts).
    ROLES_MIGRATION,
    // 2026-12-06: the intentic-network/4 node (node/schema.ts), in tables of its own: v3 data is not carried over (author
    // ids changed), and the v3 tables above stay, the sandbox's own v3 envelopes listed read-only
    // (node/earlier/earlier-v3.ts).
    NODE4_MIGRATION,
    // 2026-12-06: the intentic-network/4 authors this sandbox follows (node/follow/follow-store.ts).
    FOLLOW4_MIGRATION,
    // 2026-12-06: the roles' tables for intentic-network/4 (node/roles/role-schema.ts).
    ROLES4_MIGRATION,
] as const;

type Row = Record<string, SQLOutputValue>;
const sourceRow = (raw: Row): Source => {
    const row = z.looseObject({ enabled: z.number() }).parse(raw);
    return SourceSchema.parse({ ...row, enabled: row.enabled === 1 });
};
// A feed page's rows leave out `original` (a Nostr event, an Atlas envelope): `item(id)` reads it.
const ItemRowSchema = z.looseObject({ record: z.string(), labels: z.string(), proof: z.string(), original: z.string().nullable().optional(), nativeUrl: z.string().nullable() });
const itemRow = (raw: Row): Item => {
    const row = ItemRowSchema.parse(raw);
    return ItemSchema.parse({
        ...row, record: JSON.parse(row.record), labels: JSON.parse(row.labels), proof: JSON.parse(row.proof),
        original: row.original === null || row.original === undefined ? undefined : JSON.parse(row.original), nativeUrl: row.nativeUrl ?? undefined,
    });
};
const FEED_COLUMNS = "id, sourceId, nativeId, nativeUrl, record, fetchedAt, publishedAt, proof, score, summary, labels, curatedAt";
const itemId = (sourceId: string, nativeId: string): string => createHash("sha256").update(JSON.stringify([sourceId, nativeId])).digest("hex");

// The old verification columns, kept as a coarse index of the proof (the `signed` scope reads `verification`): only a
// verified proof is `signature-valid`; a pending one is still `unsigned` until its check passes.
const coarseOf = (proof: Proof): [verification: string, verifiedBy: string | null, signingKey: string | null] => [
    proof.status === "verified" ? "signature-valid" : proof.status === "failed" ? "signature-invalid" : "unsigned",
    proof.scheme === "https" ? null : proof.scheme,
    proof.signer ?? null,
];
// The source's own payload as JSON (records.ts `OriginalSchema`), and identity documents: JSON values, stored as text.
type Json = z.infer<typeof OriginalSchema>;
const originalText = (original: Json | undefined): string | null => (original === undefined ? null : JSON.stringify(OriginalSchema.parse(original)));

// What a read changes about an item already stored. A record that differs is new words (curation cleared); the same record
// with another proof only re-says who signed it. An incoming `pending` proof never undoes a check done out of band
// (server/verify/): the same record, unchecked again by this poll, keeps the proof and original stored.
const changeOf = (previous: Item | undefined, item: BridgeItem): "none" | "proof" | "record" => {
    if (previous === undefined) {return "record";}
    // A copy that fails its check never replaces one that verified: a Nostr event's or an Atlas envelope's native id is the
    // hash of what was signed, so a failing copy under that id (other words, or a broken signature) is a relay's forgery.
    if (previous.proof.status === "verified" && item.proof.status === "failed") {return "none";}
    if (JSON.stringify(previous.record) !== JSON.stringify(item.record)) {return "record";}
    if (item.proof.status === "pending") {return "none";}
    // A binding the read settled differently (a NIP-05 name that now maps the key, or no longer does) is a new proof too.
    const same = previous.proof.status === item.proof.status && previous.proof.signer === item.proof.signer && JSON.stringify(previous.proof.binding) === JSON.stringify(item.proof.binding);
    return same ? "none" : "proof";
};
const searchTextOf = (record: NetworkRecord): string => [
    record.headline, record.text, record.articleBody, record.author?.name, record.author?.alternateName, record.publisher?.name,
    record.sharedContent?.headline, record.sharedContent?.text, ...record.keywords,
].filter(Boolean).join("\n");
// The identity documents the verifiers cache (a DID document, a NIP-05 answer), by what they were asked for.
export interface CachedIdentity { readonly kind: string; readonly document: Json; readonly fetchedAt: number }

export class NetworkStore {
    readonly db: DatabaseSync;
    readonly fullText: boolean;
    constructor(path: string) {
        this.db = new DatabaseSync(path);
        this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
        const version = z.object({ user_version: z.number() }).parse(this.db.prepare("PRAGMA user_version").get()).user_version;
        if (version > MIGRATIONS.length) {
            this.db.close();
            throw new Error("Network database is newer than this extension");
        }
        for (let i = version; i < MIGRATIONS.length; i++) {
            this.transaction(() => {
                this.db.exec(MIGRATIONS[i]!);
                this.db.exec(`PRAGMA user_version = ${i + 1}`);
            });
        }
        // Whether this SQLite was built with FTS5, asked of SQLite itself; without it, search falls back to LIKE.
        this.fullText = z.object({ fts5: z.number() }).parse(this.db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS fts5").get()).fts5 === 1;
        if (this.fullText) {
            this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS item_search USING fts5(searchText, content='items', content_rowid='rowid');
                CREATE TRIGGER IF NOT EXISTS items_insert AFTER INSERT ON items BEGIN
                    INSERT INTO item_search(rowid, searchText) VALUES (new.rowid, new.searchText); END;
                CREATE TRIGGER IF NOT EXISTS items_delete AFTER DELETE ON items BEGIN
                    INSERT INTO item_search(item_search, rowid, searchText) VALUES ('delete', old.rowid, old.searchText); END;
                CREATE TRIGGER IF NOT EXISTS items_update AFTER UPDATE ON items BEGIN
                    INSERT INTO item_search(item_search, rowid, searchText) VALUES ('delete', old.rowid, old.searchText);
                    INSERT INTO item_search(rowid, searchText) VALUES (new.rowid, new.searchText); END;`);
            // Covers a database first opened on an SQLite build without FTS5.
            this.db.exec("INSERT INTO item_search(item_search) VALUES ('rebuild')");
        }
    }
    transaction<T>(run: () => T): T {
        if (this.db.isTransaction) {return run();}
        this.db.exec("BEGIN IMMEDIATE");
        try { const result = run(); this.db.exec("COMMIT"); return result; }
        catch (error) { if (this.db.isTransaction) {this.db.exec("ROLLBACK");} throw error; }
    }
    close(): void { this.db.close(); }
    sources(): Source[] { return this.db.prepare("SELECT * FROM sources ORDER BY createdAt, id").all().map(sourceRow); }
    source(id: string): Source | undefined { const row = this.db.prepare("SELECT * FROM sources WHERE id = ?").get(id); return row ? sourceRow(row) : undefined; }
    add(input: z.input<typeof AddSourceSchema>, now: number): Source {
        const source = AddSourceSchema.parse(input);
        if (this.sources().length >= 200) {throw new Error("Network supports up to 200 sources");}
        const id = randomUUID();
        this.db.prepare("INSERT INTO sources(id, kind, address, label, schemaType, createdAt) VALUES (?, ?, ?, ?, ?, ?)").run(id, source.kind, source.address, source.label || source.address, source.schemaType, now);
        return this.source(id)!;
    }
    remove(id: string): void { this.db.prepare("DELETE FROM sources WHERE id = ?").run(id); }
    // The same source read from a new address: its items, label and switch stay, its validators and backoff start over.
    readFrom(id: string, address: string): void {
        this.db.prepare("UPDATE sources SET address=?, etag=NULL, lastModified=NULL, failures=0, lastError=NULL, nextPollAt=0 WHERE id=?").run(address, id);
    }
    flag(name: string): boolean { return this.db.prepare("SELECT 1 FROM flags WHERE name = ?").get(name) !== undefined; }
    setFlag(name: string, now = Date.now()): void { this.db.prepare("INSERT OR IGNORE INTO flags(name, at) VALUES (?, ?)").run(name, now); }
    // An item its source withdrew (a peer's tombstone): it leaves this store too.
    forget(sourceId: string, nativeIds: readonly string[]): void {
        for (const nativeId of nativeIds) {this.db.prepare("DELETE FROM items WHERE id = ?").run(itemId(sourceId, nativeId));}
    }
    enable(id: string, enabled: boolean): void { this.db.prepare("UPDATE sources SET enabled = ? WHERE id = ?").run(Number(enabled), id); }
    polled(id: string, state: Pick<Source, "lastPollAt" | "nextPollAt" | "failures" | "lastError" | "etag" | "lastModified">): void {
        this.db.prepare("UPDATE sources SET lastPollAt=?, nextPollAt=?, failures=?, lastError=?, etag=?, lastModified=? WHERE id=?").run(state.lastPollAt, state.nextPollAt, state.failures, state.lastError, state.etag, state.lastModified, id);
    }
    ingest(sourceId: string, incoming: readonly BridgeItem[], now: number): number {
        let changed = 0;
        this.transaction(() => {
            for (const raw of incoming) {
                const item = BridgeItemSchema.parse(raw);
                const id = itemId(sourceId, item.nativeId);
                const change = changeOf(this.item(id), item);
                if (change === "proof") {
                    this.setProof(id, item.proof, item.original);
                } else if (change === "record") {
                    this.upsert(sourceId, id, item, now);
                }
                changed += change === "none" ? 0 : 1;
            }
        });
        return changed;
    }
    // New words: the record, its proof and original replace what was stored, and the curator's judgement of the old words goes.
    private upsert(sourceId: string, id: string, item: BridgeItem, now: number): void {
        this.db.prepare(`INSERT INTO items(id, sourceId, nativeId, nativeUrl, record, type, searchText, fetchedAt, publishedAt, proof, original, verification, verifiedBy, signingKey)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET nativeUrl=excluded.nativeUrl, record=excluded.record, type=excluded.type,
            searchText=excluded.searchText, publishedAt=excluded.publishedAt, proof=excluded.proof, original=excluded.original,
            verification=excluded.verification, verifiedBy=excluded.verifiedBy, signingKey=excluded.signingKey,
            score=NULL, summary=NULL, labels='[]', curatedAt=NULL`).run(
            id, sourceId, item.nativeId, item.nativeUrl ?? null, JSON.stringify(item.record), item.record["@type"], searchTextOf(item.record), now,
            item.record.datePublished ? Date.parse(item.record.datePublished) : null, JSON.stringify(item.proof), originalText(item.original), ...coarseOf(item.proof),
        );
    }
    // A verifier's answer about one item (server/verify/): its proof, and the original it checked when it brings one (left
    // out, the stored original stays). The curator's judgement stays: the words did not change. False when no such item is
    // stored.
    setProof(id: string, proof: Proof, original?: Json): boolean {
        const parsed = ProofSchema.parse(proof);
        const result = this.db.prepare(`UPDATE items SET proof=?, original=COALESCE(?, original), verification=?, verifiedBy=?, signingKey=? WHERE id=?`).run(
            JSON.stringify(parsed), originalText(original), ...coarseOf(parsed), id,
        );
        return Number(result.changes) > 0;
    }
    // Items of one source still waiting for their signature check, newest first, with their originals (what a check runs on).
    pendingProofs(sourceId: string, limit: number): Item[] {
        return this.db.prepare(`SELECT * FROM items WHERE sourceId=? AND json_extract(proof, '$.status')='pending'
            ORDER BY COALESCE(publishedAt, fetchedAt) DESC, id DESC LIMIT ?`).all(sourceId, limit).map(itemRow);
    }
    // A source's face as a read found it (poller.ts); null clears it.
    setIcon(sourceId: string, icon: string | null): void { this.db.prepare("UPDATE sources SET icon=? WHERE id=?").run(icon, sourceId); }
    identity(key: string): CachedIdentity | undefined {
        const row = this.db.prepare("SELECT kind, document, fetchedAt FROM identities WHERE key=?").get(key);
        if (row === undefined) {return undefined;}
        const parsed = z.object({ kind: z.string(), document: z.string(), fetchedAt: z.number() }).parse(row);
        return { kind: parsed.kind, document: z.json().parse(JSON.parse(parsed.document)), fetchedAt: parsed.fetchedAt };
    }
    setIdentity(key: string, kind: string, document: Json, fetchedAt: number): void {
        this.db.prepare("INSERT INTO identities(key, kind, document, fetchedAt) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET kind=excluded.kind, document=excluded.document, fetchedAt=excluded.fetchedAt")
            .run(key, kind, JSON.stringify(z.json().parse(document)), fetchedAt);
    }
    item(id: string): Item | undefined { const row = this.db.prepare("SELECT * FROM items WHERE id=?").get(id); return row ? itemRow(row) : undefined; }
    search(raw: Partial<Search> = {}, curated = false): Item[] {
        const input = SearchSchema.parse(raw);
        const where: string[] = [];
        const args: SQLInputValue[] = [];
        if (input.query?.trim()) {
            const text = this.textClause(input.query);
            where.push(text.sql);
            args.push(...text.args);
        }
        if (input.type) { where.push("type=?"); args.push(input.type); }
        if (input.source) { where.push("sourceId=?"); args.push(input.source); }
        if (input.since) { where.push("COALESCE(publishedAt, fetchedAt)>=?"); args.push(Date.parse(input.since)); }
        if (input.uncurated) {where.push("curatedAt IS NULL");}
        args.push(input.limit);
        return this.db.prepare(`SELECT * FROM items ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
            ORDER BY ${curated ? "COALESCE(score, 0) DESC," : ""} COALESCE(publishedAt, fetchedAt) DESC, id LIMIT ?`).all(...args).map(itemRow);
    }
    // Words to find: every word, through FTS5 where SQLite has it, else the whole phrase by escaped LIKE.
    private textClause(query: string): Clause {
        if (this.fullText) {
            return { sql: "rowid IN (SELECT rowid FROM item_search WHERE item_search MATCH ?)", args: [query.trim().split(/\s+/u).map((word) => `"${word.replaceAll('"', '""')}"`).join(" AND ")] };
        }
        return { sql: "searchText LIKE ? ESCAPE '\\'", args: [`%${query.trim().replaceAll(/[%_\\]/gu, "\\$&")}%`] };
    }
    // THE FEED, a page at a time (feed-query.ts): one scope, an optional search, and the rows strictly after the cursor in
    // the order asked. `next` is null on the last page. Pages leave out each item's original.
    feed(raw: Partial<FeedQuery> = {}): FeedPage {
        const query = FeedQuerySchema.parse(raw);
        const clauses = [scopeClause(query.scope), query.q ? this.textClause(query.q) : undefined, query.cursor === undefined ? undefined : afterClause(query.order, query.cursor)]
            .filter((clause) => clause !== undefined);
        const rows = this.db.prepare(`SELECT ${FEED_COLUMNS} FROM items ${clauses.length ? `WHERE ${clauses.map((clause) => clause.sql).join(" AND ")}` : ""}
            ORDER BY ${orderClause(query.order)} LIMIT ?`).all(...clauses.flatMap((clause) => clause.args), query.limit + 1).map(itemRow);
        const items = rows.slice(0, query.limit);
        const last = items.at(-1);
        return { items, next: rows.length > query.limit && last !== undefined ? cursorAfter(query.order, last) : null };
    }
    // How many items each scope of the feed's index holds: every source (none read yet counts 0), and the curator's twenty
    // most used labels.
    counts(): FeedCounts {
        const kinds = z.object({ everything: z.number(), posts: z.number(), articles: z.number(), signed: z.number() }).parse(this.db.prepare(`SELECT ${KIND_COUNTS} FROM items`).get());
        const sources = z.array(z.object({ id: z.string(), count: z.number() })).parse(this.db.prepare("SELECT sources.id AS id, COUNT(items.id) AS count FROM sources LEFT JOIN items ON items.sourceId = sources.id GROUP BY sources.id").all());
        const topics = z.array(z.object({ label: z.string(), count: z.number() })).parse(this.db.prepare(`SELECT label.value AS label, COUNT(DISTINCT items.id) AS count
            FROM items, json_each(items.labels) AS label WHERE label.type = 'text' GROUP BY label.value ORDER BY count DESC, label LIMIT 20`).all());
        return { all: kinds.everything, posts: kinds.posts, articles: kinds.articles, signed: kinds.signed, sources: Object.fromEntries(sources.map((source) => [source.id, source.count])), topics };
    }
    uncuratedCount(): number {
        return z.object({ count: z.number() }).parse(this.db.prepare("SELECT COUNT(*) AS count FROM items WHERE curatedAt IS NULL").get()).count;
    }
    curate(entries: readonly z.infer<typeof CurateSchema>[], now: number): void {
        const parsed = z.array(CurateSchema).min(1).max(100).parse(entries);
        this.transaction(() => {
            for (const entry of parsed) {
                if (!this.item(entry.id)) {throw new Error(`Unknown item: ${entry.id}`);}
                this.db.prepare("UPDATE items SET score=?, summary=?, labels=?, curatedAt=? WHERE id=?").run(entry.score, entry.summary, JSON.stringify(entry.labels), now, entry.id);
            }
        });
    }
    prune(now: number, days: number, maxItems: number): void {
        this.transaction(() => {
            this.db.prepare("DELETE FROM items WHERE MIN(COALESCE(publishedAt, fetchedAt), fetchedAt) < ?").run(now - days * 86400000);
            this.db.prepare("DELETE FROM items WHERE id NOT IN (SELECT id FROM items ORDER BY COALESCE(publishedAt, fetchedAt) DESC, id LIMIT ?)").run(maxItems);
            // The verifiers' identity documents past the time each kind is kept (server/verify/identity-cache.ts).
            for (const [kind, kept] of Object.entries(IDENTITY_KEPT_MS)) {
                this.db.prepare("DELETE FROM identities WHERE kind = ? AND fetchedAt < ?").run(kind, now - kept);
            }
            this.db.prepare(`DELETE FROM identities WHERE fetchedAt < ?`).run(now - IDENTITY_KEPT_LONGEST_MS);
        });
    }
}
