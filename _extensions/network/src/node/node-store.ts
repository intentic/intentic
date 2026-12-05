import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
    type Checkpoint,
    CheckpointSchema,
    canonicalJson,
    type Edge,
    type EdgeRel,
    REL,
    type Entry,
    type EntryChoice,
    EntrySchema,
    fromHex,
    type Hash,
    type NetworkRecord,
    RecordKeySchema,
    RecordSchema,
    type ServedEntry,
} from "@intentic/network-protocol";
import { type SandboxIdentity, SandboxIdentitySchema } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";

/* THE NODE'S TABLES (schema.ts), behind one class over the extension's database. Every write that spans tables runs in
   one transaction: an entry and its checkpoint, a foreign entry and its edges, so a crash leaves either both or neither.
   The edges and words of a key always describe its current record: a put replaces them, a del removes them, and an
   erased position takes its own with it. */

export type CosignMode = `offered` | `required`;

export interface NodeDraft {
    readonly id: string;
    readonly choice: EntryChoice;
    readonly digest: string;
    readonly cosign: CosignMode;
    readonly createdAt: number;
    readonly doneSeq?: number | undefined;
}

export interface PinnedAuthor {
    readonly address: string;
    readonly host: string;
    readonly document: SandboxIdentity;
    readonly state: `ok` | `held`;
    readonly problem: string | null;
}

// One position of the own log as the store holds it: the entry, absent once erased.
export interface OwnRow {
    readonly seq: number;
    readonly leaf: string;
    readonly entry?: Entry | undefined;
}

// A foreign entry with what proved it, as it was verified.
export interface ForeignRow {
    readonly address: string;
    readonly seq: number;
    readonly leaf: string;
    readonly key: string;
    readonly entry?: Entry | undefined;
    readonly checkpoint: Checkpoint;
    readonly proof: readonly string[];
}

// A row of the reverse index or of the words: whose record, at which position, and the page cursor's parts.
export interface IndexRow {
    readonly id: number;
    readonly address: string;
    readonly seq: number;
    readonly key: string;
    readonly at: string;
}

// Where a page continues: strictly after this time and row.
export interface After {
    readonly at: string;
    readonly id: number;
}

export interface Words {
    readonly text: string;
    readonly type: string;
    readonly lang?: string | undefined;
}

// What an accepted entry changes: its edges and words, for a put that is now its key's latest.
export interface Indexing {
    readonly edges: readonly Edge[];
    readonly words?: Words | undefined;
}

// A draft's choice as stored: what entryDigest is recomputed over when the yes arrives.
const ChoiceSchema = z.object({ op: z.enum([`put`, `del`]), key: RecordKeySchema, record: RecordSchema.optional(), erases: z.array(z.number().int().min(0)).optional() });
const IndexRowSchema = z.object({ id: z.number(), address: z.string(), seq: z.number(), key: z.string(), at: z.string() });
const entryOf = (text: string | null): Entry | undefined => (text === null ? undefined : EntrySchema.parse(JSON.parse(text)));
const hexToHash = (hex: string): Hash => fromHex(hex) ?? new Uint8Array(32);

// The words a record carries, for index/search: every text field the profiles name, and its keywords.
// A record of a type without a profile may hold anything in these fields: only strings are words.
const Text = z.string();
const Keywords = z.array(z.unknown());
export const wordsOf = (record: NetworkRecord): Words | undefined => {
    const fields = [`headline`, `name`, `alternateName`, `abstract`, `text`, `articleBody`, `description`].map((field) => record[field]);
    const keywords = Keywords.safeParse(record[`keywords`]).data ?? [];
    const text = [...fields, ...keywords].flatMap((value) => Text.safeParse(value).data ?? []).filter((value) => value.trim() !== ``).join(`\n`);
    return text === `` ? undefined : { text, type: record[`@type`], lang: Text.safeParse(record[`inLanguage`]).data };
};

export class NodeStore {
    constructor(
        private readonly db: DatabaseSync,
        readonly fullText: boolean,
    ) {
        if (fullText) {
            this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS node_search USING fts5(text, content='node_texts', content_rowid='id');
                CREATE TRIGGER IF NOT EXISTS node_texts_insert AFTER INSERT ON node_texts BEGIN
                    INSERT INTO node_search(rowid, text) VALUES (new.id, new.text); END;
                CREATE TRIGGER IF NOT EXISTS node_texts_delete AFTER DELETE ON node_texts BEGIN
                    INSERT INTO node_search(node_search, rowid, text) VALUES ('delete', old.id, old.text); END;
                CREATE TRIGGER IF NOT EXISTS node_texts_update AFTER UPDATE ON node_texts BEGIN
                    INSERT INTO node_search(node_search, rowid, text) VALUES ('delete', old.id, old.text);
                    INSERT INTO node_search(rowid, text) VALUES (new.id, new.text); END;`);
            // Covers a database first opened on an SQLite build without FTS5.
            this.db.exec(`INSERT INTO node_search(node_search) VALUES ('rebuild')`);
        }
    }

    transaction<T>(run: () => T): T {
        if (this.db.isTransaction) {
            return run();
        }
        this.db.exec(`BEGIN IMMEDIATE`);
        try {
            const result = run();
            this.db.exec(`COMMIT`);
            return result;
        } catch (error) {
            if (this.db.isTransaction) {
                this.db.exec(`ROLLBACK`);
            }
            throw error;
        }
    }

    // ---- the own log

    size(): number {
        return z.object({ size: z.number() }).parse(this.db.prepare(`SELECT COUNT(*) AS size FROM node_entries`).get()).size;
    }

    leaves(size = this.size()): Hash[] {
        return this.db
            .prepare(`SELECT leaf FROM node_entries WHERE seq < ? ORDER BY seq`)
            .all(size)
            .map((row) => hexToHash(z.object({ leaf: z.string() }).parse(row).leaf));
    }

    own(seq: number): OwnRow | undefined {
        const row = this.db.prepare(`SELECT seq, leaf, entry FROM node_entries WHERE seq = ?`).get(seq);
        if (row === undefined) {
            return undefined;
        }
        const parsed = z.object({ seq: z.number(), leaf: z.string(), entry: z.string().nullable() }).parse(row);
        return { seq: parsed.seq, leaf: parsed.leaf, entry: entryOf(parsed.entry) };
    }

    served(start: number, end: number): ServedEntry[] {
        return this.db
            .prepare(`SELECT seq, leaf, entry FROM node_entries WHERE seq >= ? AND seq < ? ORDER BY seq`)
            .all(start, end)
            .map((raw) => {
                const row = z.object({ seq: z.number(), leaf: z.string(), entry: z.string().nullable() }).parse(raw);
                const entry = entryOf(row.entry);
                return entry === undefined ? { seq: row.seq, erased: true as const, leaf: row.leaf } : { seq: row.seq, entry };
            });
    }

    // The record now at a key of the own log: its latest entry, when that is a put whose words are still here.
    current(key: string): { readonly seq: number; readonly entry: Entry } | undefined {
        const row = this.db.prepare(`SELECT seq, entry FROM node_entries WHERE key = ? ORDER BY seq DESC LIMIT 1`).get(key);
        if (row === undefined) {
            return undefined;
        }
        const parsed = z.object({ seq: z.number(), entry: z.string().nullable() }).parse(row);
        const entry = entryOf(parsed.entry);
        return entry?.op === `put` ? { seq: parsed.seq, entry } : undefined;
    }

    // Whether the own log ever held a record at this key (what a by-key reference may name).
    holdsKey(key: string): boolean {
        return this.db.prepare(`SELECT 1 FROM node_entries WHERE key = ? LIMIT 1`).get(key) !== undefined;
    }

    // The types of the records the own log holds now, its catalog left out: what DataCatalog/self lists.
    currentTypes(): string[] {
        return this.db
            .prepare(`SELECT e.type AS type FROM node_entries e JOIN (SELECT key, MAX(seq) AS seq FROM node_entries GROUP BY key) latest
                ON e.key = latest.key AND e.seq = latest.seq WHERE e.op = 'put' AND e.entry IS NOT NULL AND e.type <> 'DataCatalog' GROUP BY e.type ORDER BY e.type`)
            .all()
            .map((row) => z.object({ type: z.string() }).parse(row).type);
    }

    // The positions at a key whose words are still here, oldest first: what withdrawing that record erases (at most the
    // newest 64, as many as one entry may name).
    wordsAt(key: string): number[] {
        return this.db
            .prepare(`SELECT seq FROM (SELECT seq FROM node_entries WHERE key = ? AND op = 'put' AND entry IS NOT NULL ORDER BY seq DESC LIMIT 64) ORDER BY seq`)
            .all(key)
            .map((row) => z.object({ seq: z.number() }).parse(row).seq);
    }

    // How many entries `newest` can list: the log's size less the catalog entries the node writes by itself.
    listedCount(): number {
        return z.object({ count: z.number() }).parse(this.db.prepare(`SELECT COUNT(*) AS count FROM node_entries WHERE type <> 'DataCatalog'`).get()).count;
    }

    // The newest entries of the own log, the catalog the node keeps by itself left out, each with whether it is still
    // the record its key holds.
    newest(limit: number): (OwnRow & { readonly key: string; readonly type: string; readonly op: `put` | `del`; readonly at: string; readonly current: boolean })[] {
        return this.db
            .prepare(`SELECT e.seq AS seq, e.leaf AS leaf, e.entry AS entry, e.key AS key, e.type AS type, e.op AS op, e.at AS at,
                (e.op = 'put' AND e.entry IS NOT NULL AND e.seq = (SELECT MAX(l.seq) FROM node_entries l WHERE l.key = e.key)) AS current
                FROM node_entries e WHERE e.type <> 'DataCatalog' ORDER BY e.seq DESC LIMIT ?`)
            .all(limit)
            .map((raw) => {
                const row = z.object({ seq: z.number(), leaf: z.string(), entry: z.string().nullable(), key: z.string(), type: z.string(), op: z.enum([`put`, `del`]), at: z.string(), current: z.number() }).parse(raw);
                return { ...row, entry: entryOf(row.entry), current: row.current === 1 };
            });
    }

    // One entry appended with the checkpoint that covers it, the payloads it erases gone, and the index of its key brought
    // to what the key holds now.
    appendOwn(address: string, entry: Entry, leaf: string, checkpoint: Checkpoint, signedAt: number, indexing: Indexing): void {
        const type = entry.key.slice(0, entry.key.indexOf(`/`));
        this.transaction(() => {
            this.db
                .prepare(`INSERT INTO node_entries(seq, leaf, entry, key, type, op, at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
                .run(entry.seq, leaf, canonicalJson(entry), entry.key, type, entry.op, entry.at);
            for (const position of entry.erases ?? []) {
                this.db.prepare(`UPDATE node_entries SET entry = NULL WHERE seq = ?`).run(position);
            }
            this.forgetPositions(address, entry.erases ?? []);
            this.reindex(address, entry, indexing);
            this.db.prepare(`INSERT OR REPLACE INTO node_checkpoints(size, checkpoint, signedAt) VALUES (?, ?, ?)`).run(entry.seq + 1, JSON.stringify(checkpoint), signedAt);
        });
    }

    checkpoint(): Checkpoint | undefined {
        const row = this.db.prepare(`SELECT checkpoint FROM node_checkpoints ORDER BY size DESC LIMIT 1`).get();
        return row === undefined ? undefined : CheckpointSchema.parse(JSON.parse(z.object({ checkpoint: z.string() }).parse(row).checkpoint));
    }

    // ---- foreign entries

    foreign(address: string, seq: number): ForeignRow | undefined {
        const row = this.db.prepare(`SELECT address, seq, leaf, key, entry, checkpoint, proof FROM node_foreign WHERE address = ? AND seq = ?`).get(address, seq);
        if (row === undefined) {
            return undefined;
        }
        const parsed = z.object({ address: z.string(), seq: z.number(), leaf: z.string(), key: z.string(), entry: z.string().nullable(), checkpoint: z.string(), proof: z.string() }).parse(row);
        return {
            address: parsed.address,
            seq: parsed.seq,
            leaf: parsed.leaf,
            key: parsed.key,
            entry: entryOf(parsed.entry),
            checkpoint: CheckpointSchema.parse(JSON.parse(parsed.checkpoint)),
            proof: z.array(z.string()).parse(JSON.parse(parsed.proof)),
        };
    }

    // The latest position of an author's key this node accepted, and whether that key is indexed here now.
    foreignLatest(address: string, key: string): { readonly seq: number; readonly indexed: boolean } | undefined {
        const row = this.db.prepare(`SELECT MAX(seq) AS seq FROM node_foreign WHERE address = ? AND key = ?`).get(address, key);
        const seq = z.object({ seq: z.number().nullable() }).parse(row).seq;
        if (seq === null) {
            return undefined;
        }
        return { seq, indexed: this.db.prepare(`SELECT 1 FROM node_edges WHERE address = ? AND key = ? LIMIT 1`).get(address, key) !== undefined };
    }

    // A verified foreign entry, stored with its proof. `latest` says whether it is now its key's newest here: only then does
    // it change the index (an older one arriving late is kept, and indexes nothing).
    acceptForeign(entry: Entry, accepted: { readonly address: string; readonly leaf: string; readonly checkpoint: Checkpoint; readonly proof: readonly string[]; readonly at: number; readonly latest: boolean; readonly indexing: Indexing }): void {
        const { address } = accepted;
        const type = entry.key.slice(0, entry.key.indexOf(`/`));
        this.transaction(() => {
            this.db
                .prepare(`INSERT OR IGNORE INTO node_foreign(address, seq, leaf, entry, key, type, op, at, checkpoint, proof, verifiedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                .run(address, entry.seq, accepted.leaf, canonicalJson(entry), entry.key, type, entry.op, entry.at, JSON.stringify(accepted.checkpoint), JSON.stringify(accepted.proof), accepted.at);
            for (const position of entry.erases ?? []) {
                this.db.prepare(`UPDATE node_foreign SET entry = NULL WHERE address = ? AND seq = ?`).run(address, position);
            }
            this.forgetPositions(address, entry.erases ?? []);
            if (accepted.latest) {
                this.reindex(address, entry, accepted.indexing);
            }
        });
    }

    // ---- the reverse index and the words

    private forgetPositions(address: string, positions: readonly number[]): void {
        for (const position of positions) {
            this.db.prepare(`DELETE FROM node_edges WHERE address = ? AND seq = ?`).run(address, position);
            this.db.prepare(`DELETE FROM node_texts WHERE address = ? AND seq = ?`).run(address, position);
        }
    }

    private reindex(address: string, entry: Entry, indexing: Indexing): void {
        this.db.prepare(`DELETE FROM node_edges WHERE address = ? AND key = ?`).run(address, entry.key);
        this.db.prepare(`DELETE FROM node_texts WHERE address = ? AND key = ?`).run(address, entry.key);
        if (entry.op !== `put`) {
            return;
        }
        for (const edge of indexing.edges) {
            this.db.prepare(`INSERT OR REPLACE INTO node_edges(target, rel, address, seq, key, at) VALUES (?, ?, ?, ?, ?, ?)`).run(edge.target, edge.rel, address, entry.seq, entry.key, entry.at);
        }
        const words = indexing.words;
        if (words !== undefined) {
            this.db.prepare(`INSERT INTO node_texts(address, seq, key, type, lang, at, text) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(address, entry.seq, entry.key, words.type, words.lang ?? null, entry.at, words.text);
        }
    }

    // The current edges an author's key holds here (what a del of it takes away, and whom it told).
    edgesOf(address: string, key: string): Edge[] {
        return this.db
            .prepare(`SELECT target, rel FROM node_edges WHERE address = ? AND key = ?`)
            .all(address, key)
            .map((row) => z.object({ target: z.string(), rel: z.string().regex(REL) }).parse(row));
    }

    refs(target: string, rel: EdgeRel | undefined, after: After | undefined, limit: number): IndexRow[] {
        const where = [`target = ?`];
        const args: SQLInputValue[] = [target];
        if (rel !== undefined) {
            where.push(`rel = ?`);
            args.push(rel);
        }
        if (after !== undefined) {
            where.push(`(at > ? OR (at = ? AND id > ?))`);
            args.push(after.at, after.at, after.id);
        }
        return this.db
            .prepare(`SELECT id, address, seq, key, at FROM node_edges WHERE ${where.join(` AND `)} ORDER BY at, id LIMIT ?`)
            .all(...args, limit)
            .map((row) => IndexRowSchema.parse(row));
    }

    counts(target: string): Partial<Record<EdgeRel, number>> {
        const rows = this.db.prepare(`SELECT rel, COUNT(*) AS count FROM node_edges WHERE target = ? GROUP BY rel`).all(target);
        return Object.fromEntries(rows.map((row) => {
            const parsed = z.object({ rel: z.string(), count: z.number() }).parse(row);
            return [parsed.rel, parsed.count];
        }));
    }

    // Current records whose words hold every word of `query` (FTS5), or the phrase (escaped LIKE), newest first.
    search(query: string, filter: { readonly type?: string | undefined; readonly lang?: string | undefined }, after: After | undefined, limit: number): IndexRow[] {
        const where: string[] = [];
        const args: SQLInputValue[] = [];
        if (this.fullText) {
            where.push(`id IN (SELECT rowid FROM node_search WHERE node_search MATCH ?)`);
            args.push(query.trim().split(/\s+/u).map((word) => `"${word.replaceAll(`"`, `""`)}"`).join(` AND `));
        } else {
            where.push(`text LIKE ? ESCAPE '\\'`);
            args.push(`%${query.trim().replaceAll(/[%_\\]/gu, `\\$&`)}%`);
        }
        if (filter.type !== undefined) {
            where.push(`type = ?`);
            args.push(filter.type);
        }
        if (filter.lang !== undefined) {
            where.push(`lang = ?`);
            args.push(filter.lang);
        }
        if (after !== undefined) {
            where.push(`(at < ? OR (at = ? AND id < ?))`);
            args.push(after.at, after.at, after.id);
        }
        return this.db
            .prepare(`SELECT id, address, seq, key, at FROM node_texts WHERE ${where.join(` AND `)} ORDER BY at DESC, id DESC LIMIT ?`)
            .all(...args, limit)
            .map((row) => IndexRowSchema.parse(row));
    }

    // ---- drafts waiting for a yes

    saveDraft(draft: NodeDraft): void {
        this.db.prepare(`INSERT INTO node_drafts(id, choice, digest, cosign, createdAt) VALUES (?, ?, ?, ?, ?)`).run(draft.id, canonicalJson(draft.choice), draft.digest, draft.cosign, draft.createdAt);
    }

    draft(id: string): NodeDraft | undefined {
        const row = this.db.prepare(`SELECT * FROM node_drafts WHERE id = ?`).get(id);
        if (row === undefined) {
            return undefined;
        }
        const parsed = z.object({ id: z.string(), choice: z.string(), digest: z.string(), cosign: z.enum([`offered`, `required`]), createdAt: z.number(), doneSeq: z.number().nullable() }).parse(row);
        const choice = ChoiceSchema.parse(JSON.parse(parsed.choice));
        return { id: parsed.id, choice, digest: parsed.digest, cosign: parsed.cosign, createdAt: parsed.createdAt, doneSeq: parsed.doneSeq ?? undefined };
    }

    // The drafts still waiting for a yes, newest first.
    waiting(): NodeDraft[] {
        return this.db
            .prepare(`SELECT id FROM node_drafts WHERE doneSeq IS NULL ORDER BY createdAt DESC, id LIMIT 100`)
            .all()
            .flatMap((row) => this.draft(z.object({ id: z.string() }).parse(row).id) ?? []);
    }

    markDone(id: string, seq: number): void {
        this.db.prepare(`UPDATE node_drafts SET doneSeq = ? WHERE id = ?`).run(seq, id);
    }

    // ---- pinned authors

    author(address: string): PinnedAuthor | undefined {
        const row = this.db.prepare(`SELECT address, host, document, state, problem FROM node_authors WHERE address = ?`).get(address);
        if (row === undefined) {
            return undefined;
        }
        const parsed = z.object({ address: z.string(), host: z.string(), document: z.string(), state: z.enum([`ok`, `held`]), problem: z.string().nullable() }).parse(row);
        return { ...parsed, document: SandboxIdentitySchema.parse(JSON.parse(parsed.document)) };
    }

    pin(address: string, host: string, document: SandboxIdentity, at: number): void {
        this.db
            .prepare(`INSERT INTO node_authors(address, host, document, state, pinnedAt, seenAt) VALUES (?, ?, ?, 'ok', ?, ?)
                ON CONFLICT(address) DO UPDATE SET host = excluded.host, document = excluded.document, seenAt = excluded.seenAt`)
            .run(address, host, JSON.stringify(document), at, at);
    }

    holdAuthor(address: string, problem: string): void {
        this.db.prepare(`UPDATE node_authors SET state = 'held', problem = ? WHERE address = ?`).run(problem, address);
    }

    // The last checkpoint of an author's log this node verified.
    authorCheckpoint(address: string): Checkpoint | undefined {
        const row = this.db.prepare(`SELECT checkpoint FROM node_authors WHERE address = ?`).get(address);
        const text = row === undefined ? null : z.object({ checkpoint: z.string().nullable() }).parse(row).checkpoint;
        return text === null ? undefined : CheckpointSchema.parse(JSON.parse(text));
    }

    setAuthorCheckpoint(address: string, checkpoint: Checkpoint): void {
        this.db.prepare(`UPDATE node_authors SET checkpoint = ? WHERE address = ?`).run(JSON.stringify(checkpoint), address);
    }
}
