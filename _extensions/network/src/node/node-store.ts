import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
    type AuthorHeads,
    canonicalJson,
    type CheckedEnvelope,
    clipRanges,
    CONSENSUS_TIER,
    type DuplicateCount,
    type Edge,
    type EdgeRel,
    edgesOf,
    type Envelope,
    EnvelopeSchema,
    type Erased,
    type Erasure,
    type KeyStatement,
    KeyStatementSchema,
    type Lane,
    laneOf,
    type NetworkRecord,
    RANGES_MAX,
    REL,
    rangesOf,
    type ServedEnvelope,
    isConsensusTier,
    statementId,
} from "@intentic/network-protocol";
import { z } from "zod";
import { wordsOf } from "./record-words.js";

/* THE NODE'S TABLES (schema.ts NODE3_MIGRATION), behind one class over the extension's database. Every author's
   envelopes live in one table, this sandbox's own beside the ones it followed or was delivered: a holder is a holder of
   whoever it holds. Every write that spans tables runs in one transaction: an envelope, the slots it erases, its head
   and the index of its record key, so a crash leaves either all or none.

   What a record key holds now is the rule every reader applies (envelope-state.ts): of its versions not erased, the one
   with the later signed time, ties to the greater id. The edges and words of a key always describe that version: a put
   files them, a del or an erasure of it takes them away and the version before it, when one is left, comes back. */

// One envelope as the store keeps it: its place, and the envelope itself while no eraser named its slot.
export interface HeldEnvelope {
    readonly id: string;
    readonly author: string;
    readonly signer: string;
    readonly lane: Lane;
    readonly n: number;
    readonly key: string;
    readonly type: string;
    readonly op: `put` | `del`;
    readonly at: string;
    readonly via: string;
    readonly receivedAt: number;
    readonly envelope?: Envelope | undefined;
}

// A row of the reverse index or of the words: whose record, which envelope, and the page cursor's parts.
export interface IndexRow {
    readonly id: number;
    readonly author: string;
    readonly key: string;
    readonly envelope: string;
    readonly at: string;
}

// Where a page continues: strictly after this time and row.
export interface After {
    readonly at: string;
    readonly id: number;
}


// What an accepted envelope changed: whether it was new here, and the edges its record key held before (what a del took
// away, whom an edit stopped naming).
export interface Accepted {
    readonly stored: boolean;
    readonly replaced: readonly Edge[];
    // The record keys whose current version changed, its own and any its erasures reached.
    readonly touched: readonly string[];
}

const HeldRowSchema = z.object({
    id: z.string(),
    author: z.string(),
    signer: z.string(),
    lane: z.enum([`public`, `sealed`]),
    n: z.number(),
    key: z.string(),
    type: z.string(),
    op: z.enum([`put`, `del`]),
    at: z.string(),
    via: z.string(),
    receivedAt: z.number(),
    envelope: z.string().nullable(),
});
const IndexRowSchema = z.object({ id: z.number(), author: z.string(), key: z.string(), envelope: z.string(), at: z.string() });
const SlotRowSchema = z.object({ author: z.string(), signer: z.string(), lane: z.enum([`public`, `sealed`]), n: z.number(), by: z.string() });
const Count = z.object({ count: z.number() });
const HELD_COLUMNS = `id, author, signer, lane, n, key, type, op, at, via, receivedAt, envelope`;

const HeldSchema = HeldRowSchema.transform((row): HeldEnvelope => ({ ...row, envelope: row.envelope === null ? undefined : EnvelopeSchema.parse(JSON.parse(row.envelope)) }));
const typeOf = (key: string): string => key.slice(0, key.indexOf(`/`));
// What an erasure may take: never a consensus-tier record (records.ts CONSENSUS_TIER), whichever came first.
const ERASABLE = `COALESCE(envelope ->> '$.record.additionalType', '') <> '${CONSENSUS_TIER}'`;
const stubOfSlot = (slot: z.infer<typeof SlotRowSchema>): Erased => ({
    erased: slot.lane === `sealed` ? { author: slot.author, signer: slot.signer, n: slot.n, lane: `sealed` } : { author: slot.author, signer: slot.signer, n: slot.n },
    by: slot.by,
});

export class NodeStore {
    private readonly envelopeListeners = new Set<(served: ServedEnvelope) => void>();
    private readonly statementListeners = new Set<(author: string, statement: KeyStatement) => void>();

    constructor(
        private readonly db: DatabaseSync,
        readonly fullText: boolean,
    ) {
        if (fullText) {
            this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS node3_search USING fts5(text, content='node3_texts', content_rowid='id');
                CREATE TRIGGER IF NOT EXISTS node3_texts_insert AFTER INSERT ON node3_texts BEGIN
                    INSERT INTO node3_search(rowid, text) VALUES (new.id, new.text); END;
                CREATE TRIGGER IF NOT EXISTS node3_texts_delete AFTER DELETE ON node3_texts BEGIN
                    INSERT INTO node3_search(node3_search, rowid, text) VALUES ('delete', old.id, old.text); END;
                CREATE TRIGGER IF NOT EXISTS node3_texts_update AFTER UPDATE ON node3_texts BEGIN
                    INSERT INTO node3_search(node3_search, rowid, text) VALUES ('delete', old.id, old.text);
                    INSERT INTO node3_search(rowid, text) VALUES (new.id, new.text); END;`);
            // Covers a database first opened on an SQLite build without FTS5.
            this.db.exec(`INSERT INTO node3_search(node3_search) VALUES ('rebuild')`);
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

    // ---- what is told as it arrives (the stream door)

    onEnvelope(listener: (served: ServedEnvelope) => void): () => void {
        this.envelopeListeners.add(listener);
        return () => this.envelopeListeners.delete(listener);
    }

    onStatement(listener: (author: string, statement: KeyStatement) => void): () => void {
        this.statementListeners.add(listener);
        return () => this.statementListeners.delete(listener);
    }

    // ---- envelopes

    has(id: string): boolean {
        return this.db.prepare(`SELECT 1 FROM node3_envelopes WHERE id = ?`).get(id) !== undefined;
    }

    held(id: string): HeldEnvelope | undefined {
        const row = this.db.prepare(`SELECT ${HELD_COLUMNS} FROM node3_envelopes WHERE id = ?`).get(id);
        return row === undefined ? undefined : HeldSchema.parse(row);
    }

    // An envelope verified against its author's key log, kept with where it came from; its erasures applied, its head
    // raised, and the index of every record key it changed brought to what that key holds now. An envelope already held
    // changes nothing; one whose slot an eraser named before it arrived is kept as erased.
    accept(checked: CheckedEnvelope, meta: { readonly via: string; readonly receivedAt: number }): Accepted {
        const { head } = checked.envelope;
        const lane = laneOf(head);
        const result = this.transaction((): Accepted => {
            if (this.has(checked.id)) {
                return { stored: false, replaced: [], touched: [] };
            }
            const replaced = this.edgesAt(head.author, head.key);
            const erased = this.erasureOf(head.author, head.signer, lane, head.n) !== undefined && !(checked.envelope.record !== undefined && isConsensusTier(checked.envelope.record));
            this.db
                .prepare(`INSERT INTO node3_envelopes(${HELD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                .run(checked.id, head.author, head.signer, lane, head.n, head.key, typeOf(head.key), head.op, head.at, meta.via, meta.receivedAt, erased ? null : canonicalJson(checked.envelope));
            this.raise(head.author, head.signer, lane, head.n);
            const touched = new Set([head.key, ...this.applyErasures(checked.id, head.author, head.erases ?? [])]);
            for (const key of touched) {
                this.reindex(head.author, key);
            }
            return { stored: true, replaced, touched: [...touched] };
        });
        if (result.stored) {
            for (const listener of this.envelopeListeners) {
                listener(checked.envelope);
            }
        }
        return result;
    }

    // A stub a holder served, whose eraser the caller holds and checked (envelope.ts checkErased): the slot is accounted for.
    acceptStub(stub: Erased): readonly string[] {
        const { author, signer, n } = stub.erased;
        const lane: Lane = stub.erased.lane === `sealed` ? `sealed` : `public`;
        return this.transaction(() => {
            this.raise(author, signer, lane, n);
            const touched = this.applyErasures(stub.by, author, [stub.erased]);
            for (const key of touched) {
                this.reindex(author, key);
            }
            return touched;
        });
    }

    erasureOf(author: string, signer: string, lane: Lane, n: number): string | undefined {
        const row = this.db.prepare(`SELECT by FROM node3_erasures WHERE author = ? AND signer = ? AND lane = ? AND n = ?`).get(author, signer, lane, n);
        return row === undefined ? undefined : z.object({ by: z.string() }).parse(row).by;
    }

    // The slots an eraser names, recorded, and the content of what this node holds there dropped, a shelter's inbox (role-
    // schema.ts) included; the record keys whose versions that took away.
    private applyErasures(by: string, author: string, erasures: readonly Erasure[]): string[] {
        const touched = new Set<string>();
        for (const erasure of erasures) {
            const lane: Lane = erasure.lane === `sealed` ? `sealed` : `public`;
            this.db.prepare(`INSERT OR IGNORE INTO node3_erasures(author, signer, lane, n, by) VALUES (?, ?, ?, ?, ?)`).run(author, erasure.signer, lane, erasure.n, by);
            const keys = this.db
                .prepare(`SELECT DISTINCT key FROM node3_envelopes WHERE author = ? AND signer = ? AND lane = ? AND n = ? AND envelope IS NOT NULL AND ${ERASABLE}`)
                .all(author, erasure.signer, lane, erasure.n)
                .map((row) => z.object({ key: z.string() }).parse(row).key);
            this.db.prepare(`UPDATE node3_envelopes SET envelope = NULL WHERE author = ? AND signer = ? AND lane = ? AND n = ? AND ${ERASABLE}`).run(author, erasure.signer, lane, erasure.n);
            this.db
                .prepare(`DELETE FROM node3_inbox WHERE envelope ->> '$.head.author' = ? AND envelope ->> '$.head.signer' = ? AND COALESCE(envelope ->> '$.head.lane', 'public') = ? AND envelope ->> '$.head.n' = ? AND ${ERASABLE}`)
                .run(author, erasure.signer, lane, erasure.n);
            for (const key of keys) {
                touched.add(key);
            }
        }
        return [...touched];
    }

    // The head of a device key: the highest count this node verified on the public lane.
    private raise(author: string, signer: string, lane: Lane, n: number): void {
        if (lane === `public`) {
            this.db.prepare(`INSERT INTO node3_heads(author, signer, max) VALUES (?, ?, ?) ON CONFLICT(author, signer) DO UPDATE SET max = MAX(max, excluded.max)`).run(author, signer, n);
        }
    }

    // The version a record key holds now: of those not erased, the later signed time, ties to the greater id.
    current(author: string, key: string): HeldEnvelope | undefined {
        const row = this.db
            .prepare(`SELECT ${HELD_COLUMNS} FROM node3_envelopes WHERE author = ? AND key = ? AND envelope IS NOT NULL ORDER BY at DESC, id DESC LIMIT 1`)
            .get(author, key);
        return row === undefined ? undefined : HeldSchema.parse(row);
    }

    // The record a key holds now: its current version, when that is a public put.
    currentRecord(author: string, key: string): (HeldEnvelope & { readonly record: NetworkRecord }) | undefined {
        const current = this.current(author, key);
        const record = current?.op === `put` ? current.envelope?.record : undefined;
        return current === undefined || record === undefined ? undefined : { ...current, record };
    }

    private reindex(author: string, key: string): void {
        this.db.prepare(`DELETE FROM node3_edges WHERE author = ? AND key = ?`).run(author, key);
        this.db.prepare(`DELETE FROM node3_texts WHERE author = ? AND key = ?`).run(author, key);
        const current = this.currentRecord(author, key);
        if (current === undefined) {
            return;
        }
        for (const edge of edgesOf(current.record)) {
            this.db.prepare(`INSERT OR REPLACE INTO node3_edges(target, rel, author, key, envelope, at) VALUES (?, ?, ?, ?, ?, ?)`).run(edge.target, edge.rel, author, key, current.id, current.at);
        }
        const words = wordsOf(current.record);
        if (words !== undefined) {
            this.db.prepare(`INSERT INTO node3_texts(author, key, envelope, type, lang, at, text) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(author, key, current.id, words.type, words.lang ?? null, current.at, words.text);
        }
    }

    // The current edges an author's record key holds here (what a del of it takes away, and whom it was delivered to).
    edgesAt(author: string, key: string): Edge[] {
        return this.db
            .prepare(`SELECT target, rel FROM node3_edges WHERE author = ? AND key = ?`)
            .all(author, key)
            .map((row) => z.object({ target: z.string(), rel: z.string().regex(REL) }).parse(row));
    }

    // Whether an author's record key holds a record indexed here now.
    indexed(author: string, key: string): boolean {
        return this.db.prepare(`SELECT 1 FROM node3_edges WHERE author = ? AND key = ? LIMIT 1`).get(author, key) !== undefined || this.db.prepare(`SELECT 1 FROM node3_texts WHERE author = ? AND key = ?`).get(author, key) !== undefined;
    }

    // Whether this node ever held a version at an author's record key (what a by-key reference may name).
    holdsKey(author: string, key: string): boolean {
        return this.db.prepare(`SELECT 1 FROM node3_envelopes WHERE author = ? AND key = ? LIMIT 1`).get(author, key) !== undefined;
    }

    // What this node serves for counts from..to of one device key on a lane: every envelope it holds there (two at one
    // count are both served) and a stub for each erased slot.
    served(author: string, signer: string, lane: Lane, from: number, to: number): ServedEnvelope[] {
        const envelopes = this.db
            .prepare(`SELECT envelope, n FROM node3_envelopes WHERE author = ? AND signer = ? AND lane = ? AND n >= ? AND n <= ? AND envelope IS NOT NULL ORDER BY n, id`)
            .all(author, signer, lane, from, to)
            .map((row) => {
                const parsed = z.object({ envelope: z.string(), n: z.number() }).parse(row);
                return { n: parsed.n, served: EnvelopeSchema.parse(JSON.parse(parsed.envelope)) satisfies ServedEnvelope };
            });
        const stubs = this.db
            .prepare(`SELECT author, signer, lane, n, by FROM node3_erasures WHERE author = ? AND signer = ? AND lane = ? AND n >= ? AND n <= ? ORDER BY n`)
            .all(author, signer, lane, from, to)
            .map((row) => {
                const slot = SlotRowSchema.parse(row);
                return { n: slot.n, served: stubOfSlot(slot) satisfies ServedEnvelope };
            });
        // A slot whose envelope stands though erased (a consensus-tier one, never erased) serves that envelope alone.
        return [...envelopes, ...stubs.filter((stub) => !envelopes.some((each) => each.n === stub.n))].toSorted((a, b) => a.n - b.n).map((each) => each.served);
    }

    // Envelopes by id, whatever their author: a held one, or the stub for it when its slot was erased.
    byIds(ids: readonly string[]): ServedEnvelope[] {
        return ids.flatMap((id): ServedEnvelope[] => {
            const held = this.held(id);
            if (held === undefined) {
                return [];
            }
            if (held.envelope !== undefined) {
                return [held.envelope];
            }
            const by = this.erasureOf(held.author, held.signer, held.lane, held.n);
            return by === undefined ? [] : [stubOfSlot({ author: held.author, signer: held.signer, lane: held.lane, n: held.n, by })];
        });
    }

    // The counts held of a device key on the public lane, envelopes and stubs alike.
    heldCounts(author: string, signer: string): number[] {
        return this.db
            .prepare(`SELECT n FROM node3_envelopes WHERE author = ? AND signer = ? AND lane = 'public' UNION SELECT n FROM node3_erasures WHERE author = ? AND signer = ? AND lane = 'public' ORDER BY n`)
            .all(author, signer, author, signer)
            .map((row) => z.object({ n: z.number() }).parse(row).n);
    }

    // An author's heads here: per device key, the highest count verified and the counts held up to it (never a stub above).
    heads(author: string): AuthorHeads {
        const keys = this.db
            .prepare(`SELECT signer, max FROM node3_heads WHERE author = ? ORDER BY signer LIMIT 64`)
            .all(author)
            .map((row) => {
                const { signer, max } = z.object({ signer: z.string(), max: z.number() }).parse(row);
                return { key: signer, max, held: clipRanges(rangesOf(this.heldCounts(author, signer)), max).slice(0, RANGES_MAX) };
            });
        return { author, keys };
    }

    // Every author this node holds envelopes of, own first when given, then by how many it holds.
    authors(first?: string): string[] {
        const all = this.db
            .prepare(`SELECT author, COUNT(*) AS count FROM node3_envelopes GROUP BY author ORDER BY count DESC, author`)
            .all()
            .map((row) => z.object({ author: z.string() }).parse(row).author);
        return first === undefined ? all : [first, ...all.filter((author) => author !== first)];
    }

    // The record types an author's current public records hold here, its catalog left out: what DataCatalog/self lists.
    // The languages its current public records say they are in, as the index keeps them.
    currentLanguages(author: string): string[] {
        return this.db
            .prepare(`SELECT DISTINCT lang FROM node3_texts WHERE author = ? AND lang IS NOT NULL AND length(lang) BETWEEN 2 AND 35 ORDER BY lang LIMIT 16`)
            .all(author)
            .map((row) => z.object({ lang: z.string() }).parse(row).lang);
    }

    currentTypes(author: string): string[] {
        return this.db
            .prepare(`SELECT DISTINCT e.type AS type FROM node3_envelopes e WHERE e.author = ? AND e.envelope IS NOT NULL AND e.op = 'put' AND e.lane = 'public' AND e.type <> 'DataCatalog'
                AND e.id = (SELECT l.id FROM node3_envelopes l WHERE l.author = e.author AND l.key = e.key AND l.envelope IS NOT NULL ORDER BY l.at DESC, l.id DESC LIMIT 1) ORDER BY e.type`)
            .all(author)
            .map((row) => z.object({ type: z.string() }).parse(row).type);
    }

    // An author's current public records of these types, newest first: what a follower counts co-signatures over.
    currentPuts(author: string, types: readonly string[], limit: number): HeldEnvelope[] {
        return this.db
            .prepare(`SELECT ${HELD_COLUMNS} FROM node3_envelopes e WHERE e.author = ? AND e.envelope IS NOT NULL AND e.op = 'put' AND e.lane = 'public' AND e.type IN (SELECT value FROM json_each(?))
                AND e.id = (SELECT l.id FROM node3_envelopes l WHERE l.author = e.author AND l.key = e.key AND l.envelope IS NOT NULL ORDER BY l.at DESC, l.id DESC LIMIT 1) ORDER BY e.at DESC LIMIT ?`)
            .all(author, JSON.stringify(types), limit)
            .map((row) => HeldSchema.parse(row));
    }

    // The next count a device key takes on a lane: one past every count it is known to have used here.
    nextCount(author: string, signer: string, lane: Lane): number {
        const row = this.db
            .prepare(`SELECT MAX(n) AS n FROM (SELECT n FROM node3_envelopes WHERE author = ? AND signer = ? AND lane = ? UNION ALL SELECT n FROM node3_erasures WHERE author = ? AND signer = ? AND lane = ?)`)
            .get(author, signer, lane, author, signer, lane);
        return (z.object({ n: z.number().nullable() }).parse(row).n ?? 0) + 1;
    }

    // The last count a device key used on a lane, 0 for none: what a removal keeps.
    lastCount(author: string, signer: string, lane: Lane): number {
        return this.nextCount(author, signer, lane) - 1;
    }

    // The latest signed time among an author's envelopes, so a device's next one is never earlier.
    lastAt(author: string): string | undefined {
        const row = this.db.prepare(`SELECT MAX(at) AS at FROM node3_envelopes WHERE author = ?`).get(author);
        return z.object({ at: z.string().nullable() }).parse(row).at ?? undefined;
    }

    // Two different envelopes at one count of one key and lane: both kept, the key flagged (heads.ts duplicateCounts).
    duplicates(author: string): DuplicateCount[] {
        return this.db
            .prepare(`SELECT signer, lane, n, group_concat(id) AS ids FROM node3_envelopes WHERE author = ? GROUP BY signer, lane, n HAVING COUNT(*) > 1 ORDER BY signer, n LIMIT 256`)
            .all(author)
            .map((row) => {
                const parsed = z.object({ signer: z.string(), lane: z.enum([`public`, `sealed`]), n: z.number(), ids: z.string() }).parse(row);
                return { author, signer: parsed.signer, lane: parsed.lane, n: parsed.n, ids: parsed.ids.split(`,`).toSorted() };
            });
    }

    // The versions of an author's record key whose content is still here, oldest first: what withdrawing it erases.
    versionsAt(author: string, key: string, limit: number): Erasure[] {
        return this.db
            .prepare(`SELECT signer, lane, n FROM (SELECT signer, lane, n, at, id FROM node3_envelopes WHERE author = ? AND key = ? AND op = 'put' AND envelope IS NOT NULL ORDER BY at DESC, id DESC LIMIT ?) ORDER BY at, id`)
            .all(author, key, limit)
            .map((row): Erasure => {
                const parsed = z.object({ signer: z.string(), lane: z.enum([`public`, `sealed`]), n: z.number() }).parse(row);
                return parsed.lane === `sealed` ? { signer: parsed.signer, n: parsed.n, lane: `sealed` as const } : { signer: parsed.signer, n: parsed.n };
            });
    }

    // How many of an author's envelopes `newest` can list: all but the catalog the node writes by itself.
    listedCount(author: string): number {
        return Count.parse(this.db.prepare(`SELECT COUNT(*) AS count FROM node3_envelopes WHERE author = ? AND type <> 'DataCatalog'`).get(author)).count;
    }

    // An author's newest envelopes, its catalog left out, each with whether it is the version its key holds now.
    newest(author: string, limit: number): (HeldEnvelope & { readonly current: boolean })[] {
        return this.db
            .prepare(`SELECT ${HELD_COLUMNS} FROM node3_envelopes WHERE author = ? AND type <> 'DataCatalog' ORDER BY receivedAt DESC, at DESC, id DESC LIMIT ?`)
            .all(author, limit)
            .map((raw) => {
                const held = HeldSchema.parse(raw);
                return { ...held, current: held.op === `put` && held.envelope !== undefined && this.current(author, held.key)?.id === held.id };
            });
    }

    // The envelopes an author holds here received since a time, oldest first: what a follower's read brought in.
    receivedSince(author: string, since: number): HeldEnvelope[] {
        return this.db
            .prepare(`SELECT ${HELD_COLUMNS} FROM node3_envelopes WHERE author = ? AND receivedAt >= ? ORDER BY receivedAt, id`)
            .all(author, since)
            .map((row) => HeldSchema.parse(row));
    }

    // The record keys of an author whose current version may have changed since a time: those of envelopes received
    // since, and those whose versions an envelope received since erased.
    touchedSince(author: string, since: number): string[] {
        return this.db
            .prepare(`SELECT key FROM node3_envelopes WHERE author = ? AND receivedAt >= ?
                UNION SELECT e.key FROM node3_erasures r JOIN node3_envelopes e ON e.author = r.author AND e.signer = r.signer AND e.lane = r.lane AND e.n = r.n
                WHERE r.author = ? AND r.by IN (SELECT id FROM node3_envelopes WHERE author = ? AND receivedAt >= ?) ORDER BY key LIMIT 10000`)
            .all(author, since, author, author, since)
            .map((row) => z.object({ key: z.string() }).parse(row).key);
    }

    // What changes when anything is taken: a catalog page signed over an older version is signed again.
    version(): string {
        const row = this.db.prepare(`SELECT (SELECT COUNT(*) FROM node3_envelopes) AS envelopes, (SELECT COUNT(*) FROM node3_erasures) AS erasures, (SELECT COUNT(*) FROM node3_statements) AS statements`).get();
        const counts = z.object({ envelopes: z.number(), erasures: z.number(), statements: z.number() }).parse(row);
        return `${counts.envelopes}.${counts.erasures}.${counts.statements}`;
    }

    // ---- the reverse index and the words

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
            .prepare(`SELECT id, author, key, envelope, at FROM node3_edges WHERE ${where.join(` AND `)} ORDER BY at, id LIMIT ?`)
            .all(...args, limit)
            .map((row) => IndexRowSchema.parse(row));
    }

    counts(target: string): Partial<Record<EdgeRel, number>> {
        const rows = this.db.prepare(`SELECT rel, COUNT(*) AS count FROM node3_edges WHERE target = ? GROUP BY rel`).all(target);
        return Object.fromEntries(
            rows.map((row) => {
                const parsed = z.object({ rel: z.string(), count: z.number() }).parse(row);
                return [parsed.rel, parsed.count];
            }),
        );
    }

    // Current records whose words hold every word of `query` (FTS5), or the phrase (escaped LIKE), newest first.
    search(query: string, filter: { readonly type?: string | undefined; readonly lang?: string | undefined; readonly author?: string | undefined }, after: After | undefined, limit: number): IndexRow[] {
        const where: string[] = [];
        const args: SQLInputValue[] = [];
        if (this.fullText) {
            where.push(`id IN (SELECT rowid FROM node3_search WHERE node3_search MATCH ?)`);
            args.push(
                query
                    .trim()
                    .split(/\s+/u)
                    .map((word) => `"${word.replaceAll(`"`, `""`)}"`)
                    .join(` AND `),
            );
        } else {
            where.push(`text LIKE ? ESCAPE '\\'`);
            args.push(`%${query.trim().replaceAll(/[%_\\]/gu, `\\$&`)}%`);
        }
        for (const [column, value] of [[`type`, filter.type], [`lang`, filter.lang], [`author`, filter.author]] as const) {
            if (value !== undefined) {
                where.push(`${column} = ?`);
                args.push(value);
            }
        }
        if (after !== undefined) {
            where.push(`(at < ? OR (at = ? AND id < ?))`);
            args.push(after.at, after.at, after.id);
        }
        return this.db
            .prepare(`SELECT id, author, key, envelope, at FROM node3_texts WHERE ${where.join(` AND `)} ORDER BY at DESC, id DESC LIMIT ?`)
            .all(...args, limit)
            .map((row) => IndexRowSchema.parse(row));
    }

    // ---- key logs

    statements(author: string): KeyStatement[] {
        return this.db
            .prepare(`SELECT statement FROM node3_statements WHERE author = ? ORDER BY n, id LIMIT 1024`)
            .all(author)
            .map((row) => KeyStatementSchema.parse(JSON.parse(z.object({ statement: z.string() }).parse(row).statement)));
    }

    // The genesis of an author's key log this node took first: the one a second genesis never displaces here.
    genesisOf(author: string): string | undefined {
        const row = this.db.prepare(`SELECT id FROM node3_statements WHERE author = ? AND n = 0 ORDER BY receivedAt, id LIMIT 1`).get(author);
        return row === undefined ? undefined : z.object({ id: z.string() }).parse(row).id;
    }

    // Statements of an author's key log kept, each once; those new here are told to the stream. A whole chain from genesis
    // (what a check of the log settled on) replaces what was held of the author, so a holder keeps one chain, as `GET keys`
    // serves it (at most 256), and a sender cannot pile up branches that lost for every later check to verify again.
    addStatements(author: string, statements: readonly KeyStatement[], at: number): number {
        const added = this.transaction(() => {
            if (statements[0]?.statement.n === 0) {
                this.db.prepare(`DELETE FROM node3_statements WHERE author = ? AND id NOT IN (SELECT value FROM json_each(?))`).run(author, JSON.stringify(statements.map(statementId)));
            }
            return statements.filter((statement) => {
                const result = this.db
                    .prepare(`INSERT OR IGNORE INTO node3_statements(author, id, n, statement, receivedAt) VALUES (?, ?, ?, ?, ?)`)
                    .run(author, statementId(statement), statement.statement.n, canonicalJson(statement), at);
                return result.changes > 0;
            });
        });
        for (const statement of added) {
            for (const listener of this.statementListeners) {
                listener(author, statement);
            }
        }
        return added.length;
    }

    // ---- this sandbox's own author

    selfAuthor(): string | undefined {
        const row = this.db.prepare(`SELECT author FROM node3_self WHERE id = 1`).get();
        return row === undefined ? undefined : z.object({ author: z.string() }).parse(row).author;
    }

    setSelf(author: string, genesis: KeyStatement, at: number): void {
        this.transaction(() => {
            this.db.prepare(`INSERT INTO node3_self(id, author, createdAt) VALUES (1, ?, ?)`).run(author, at);
            this.addStatements(author, [genesis], at);
        });
    }

    // ---- where an author's own node answers

    bindLocator(author: string, host: string, at: number): void {
        this.db.prepare(`INSERT INTO node3_locators(author, host, boundAt) VALUES (?, ?, ?) ON CONFLICT(author, host) DO UPDATE SET boundAt = excluded.boundAt`).run(author, host, at);
    }

    locators(author: string): string[] {
        return this.db
            .prepare(`SELECT host FROM node3_locators WHERE author = ? ORDER BY boundAt DESC LIMIT 8`)
            .all(author)
            .map((row) => z.object({ host: z.string() }).parse(row).host);
    }
}
