import type { SQLInputValue } from "node:sqlite";
import {
    type AuthorHeads,
    canonicalJson,
    type CheckedEnvelope,
    type CheckedHusk,
    clipRanges,
    deletionOf,
    type DuplicateCount,
    type Edge,
    type Envelope,
    formatReference,
    huskOf,
    isDeleteAction,
    isHusk,
    keyOf,
    type KeyStatement,
    KeyStatementSchema,
    type Lane,
    laneOf,
    type NetworkRecord,
    parseReference,
    RANGES_MAX,
    rangesOf,
    type ServedEnvelope,
    ServedEnvelopeSchema,
    stateOf,
    statementId,
    type Version,
} from "@intentic/network-protocol";
import { z } from "zod";
import { NodeIndex } from "./node-index.js";

export type { After, IndexRow } from "./node-index.js";

/* THE NODE'S TABLES (schema.ts NODE4_MIGRATION), behind one class over the extension's database. Every author's
   envelopes live in one table, this sandbox's own beside the ones it followed, was delivered or was pushed: a holder is a
   holder of whoever it holds. Every write that spans tables runs in one transaction: an envelope, its head, what it
   makes this node drop, and the index of every record it changed, so a crash leaves either all or none.

   What an author says now is the rule every reader applies (envelope-state.ts `stateOf`), worked out from the records
   alone. Each row keeps the record key its record derives (`keyOf`, a DeleteAction's being the key it takes down) and,
   for a DeleteAction naming one envelope, that envelope's id, so a new envelope is settled against everything it can
   touch: the versions at its key, the envelope it names, and the DeleteActions that name any of them. Then, as
   `stateOf` says:
   - the content of every envelope a DeleteAction covers is dropped (MUST), and of every version a later one replaced
     (SHOULD): the row keeps only the husk (`{ head, sig }`), which is served in its place, so the count stays accounted
     for. This holds for an older version or a named envelope arriving after the DeleteAction that covers it, too;
   - a DeleteAction itself is never husked here, replaced or not: it is small, and it is what keeps a late copy of what
     it took down from standing again;
   - the edges and words of every record reference touched describe the record that stands there now, or nothing.
   A consensus-tier record is never dropped (`stateOf` never lists one). */

// One envelope as the store keeps it: its place, what its record derives, and what is served for it.
export interface HeldEnvelope {
    readonly id: string;
    readonly author: string;
    readonly signer: string;
    readonly lane: Lane;
    readonly n: number;
    readonly at: string;
    // The record key it is a version at (`<Type>/<rkey>`); undefined for a one-off, a sealed record or a husk never seen whole.
    readonly key?: string | undefined;
    readonly type?: string | undefined;
    // For a DeleteAction naming one envelope, that envelope's id.
    readonly names?: string | undefined;
    // Only the husk is left, and the DeleteAction that covered it when one did.
    readonly husk: boolean;
    readonly deletedBy?: string | undefined;
    readonly via: string;
    readonly receivedAt: number;
    // What is served for it: the whole envelope, or its husk.
    readonly served: ServedEnvelope;
    // The whole envelope, while its content is kept.
    readonly envelope?: Envelope | undefined;
}

// What an accepted envelope changed: whether it was new here (or whole where only its husk was held), whether its
// content is still kept, the edges the references it touched held before (whom a DeleteAction or an edit takes something
// from), and those references.
export interface Accepted {
    readonly stored: boolean;
    readonly kept: boolean;
    readonly replaced: readonly Edge[];
    readonly touched: readonly string[];
}

const HeldRowSchema = z.object({
    id: z.string(),
    author: z.string(),
    signer: z.string(),
    lane: z.enum([`public`, `sealed`]),
    n: z.number(),
    at: z.string(),
    key: z.string().nullable(),
    type: z.string().nullable(),
    names: z.string().nullable(),
    envelope: z.string(),
    husk: z.number(),
    deletedBy: z.string().nullable(),
    via: z.string(),
    receivedAt: z.number(),
});
const Count = z.object({ count: z.number() });
const HELD_COLUMNS = `id, author, signer, lane, n, at, key, type, names, envelope, husk, deletedBy, via, receivedAt`;
const DELETE_ACTION = `DeleteAction`;
// A row whose record stands: whole, and the latest whole version at its key (a one-off stands while it is whole).
const STANDS = `e.husk = 0 AND e.lane = 'public' AND e.type IS NOT NULL AND e.type <> '${DELETE_ACTION}'
    AND (e.key IS NULL OR e.id = (SELECT l.id FROM node4_envelopes l WHERE l.author = e.author AND l.key = e.key AND l.husk = 0 ORDER BY l.at DESC, l.id DESC LIMIT 1))`;

const HeldSchema = HeldRowSchema.transform((row): HeldEnvelope => {
    const served = ServedEnvelopeSchema.parse(JSON.parse(row.envelope));
    return {
        id: row.id,
        author: row.author,
        signer: row.signer,
        lane: row.lane,
        n: row.n,
        at: row.at,
        key: row.key ?? undefined,
        type: row.type ?? undefined,
        names: row.names ?? undefined,
        husk: row.husk === 1,
        deletedBy: row.deletedBy ?? undefined,
        via: row.via,
        receivedAt: row.receivedAt,
        served,
        envelope: isHusk(served) ? undefined : served,
    };
});

// The reference a record stands at: its key's, or its envelope's for a one-off.
export const keyRef = (author: string, key: string): string => formatReference({ kind: `record`, author, key });
export const envelopeRef = (author: string, id: string): string => formatReference({ kind: `envelope`, author, id });
const refOf = (held: Pick<HeldEnvelope, `author` | `id` | `key`>): string => (held.key === undefined ? envelopeRef(held.author, held.id) : keyRef(held.author, held.key));

// The envelope a DeleteAction names by id, when it names one of its own author's.
const namedBy = (record: NetworkRecord | undefined, author: string): string | undefined => {
    const deletion = record === undefined ? undefined : deletionOf(record);
    return deletion?.kind === `envelope` && deletion.author === author ? deletion.id : undefined;
};

// A held envelope as its reader sees it: with its public record while it is whole.
const versionOf = (held: HeldEnvelope): Version => ({ id: held.id, author: held.author, at: held.at, record: held.envelope?.record });

export class NodeStore extends NodeIndex {
    private readonly envelopeListeners = new Set<(served: ServedEnvelope) => void>();
    private readonly statementListeners = new Set<(author: string, statement: KeyStatement) => void>();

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

    private tell(served: ServedEnvelope): void {
        for (const listener of this.envelopeListeners) {
            listener(served);
        }
    }

    // ---- envelopes

    has(id: string): boolean {
        return this.db.prepare(`SELECT 1 FROM node4_envelopes WHERE id = ?`).get(id) !== undefined;
    }

    held(id: string): HeldEnvelope | undefined {
        const row = this.db.prepare(`SELECT ${HELD_COLUMNS} FROM node4_envelopes WHERE id = ?`).get(id);
        return row === undefined ? undefined : HeldSchema.parse(row);
    }

    // An envelope verified against its author's key set, kept with where it came from, its head raised, then settled
    // against what it can touch (above): it may drop the content of what it covers or replaces, and be husked itself on
    // arrival when something held already covers or replaces it. An envelope already held whole changes nothing; one
    // held only as a husk taken from a holder is filled in.
    accept(checked: CheckedEnvelope, meta: { readonly via: string; readonly receivedAt: number }): Accepted {
        const { envelope, id } = checked;
        const { head, record } = envelope;
        const lane = laneOf(head);
        const result = this.transaction((): Accepted => {
            const before = this.held(id);
            if (before !== undefined && (before.envelope !== undefined || before.type !== undefined)) {
                return { stored: false, kept: !before.husk, replaced: [], touched: [] };
            }
            const key = record === undefined ? null : (keyOf(record) ?? null);
            const type = record === undefined ? null : record[`@type`];
            const names = namedBy(record, head.author) ?? null;
            if (before === undefined) {
                this.db
                    .prepare(`INSERT INTO node4_envelopes(${HELD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`)
                    .run(id, head.author, head.signer, lane, head.n, head.at, key, type, names, canonicalJson(envelope), meta.via, meta.receivedAt);
            } else {
                this.db.prepare(`UPDATE node4_envelopes SET key = ?, type = ?, names = ?, envelope = ?, husk = 0, deletedBy = NULL WHERE id = ?`).run(key, type, names, canonicalJson(envelope), id);
            }
            this.raise(head.author, head.signer, lane, head.n);
            const settled = this.settle(head.author, id);
            return { stored: true, kept: this.held(id)?.husk === false, ...settled };
        });
        if (result.stored && result.kept) {
            this.tell(envelope);
        }
        return result;
    }

    // A husk a holder served, verified against its author's key set: the count is accounted for, and nothing of what it
    // carried is known here. One already held changes nothing.
    acceptHusk(checked: CheckedHusk, meta: { readonly via: string; readonly receivedAt: number }): boolean {
        const { head } = checked.husk;
        const stored = this.transaction(() => {
            if (this.has(checked.id)) {
                return false;
            }
            this.db
                .prepare(`INSERT INTO node4_envelopes(${HELD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, 1, NULL, ?, ?)`)
                .run(checked.id, head.author, head.signer, checked.lane, head.n, head.at, canonicalJson(huskOf(checked.husk)), meta.via, meta.receivedAt);
            this.raise(head.author, head.signer, checked.lane, head.n);
            // A DeleteAction held here may name it: it is accounted as deleted then.
            this.settle(head.author, checked.id);
            return true;
        });
        if (stored) {
            this.tell(huskOf(checked.husk));
        }
        return stored;
    }

    private rowsWhere(where: string, ...args: SQLInputValue[]): HeldEnvelope[] {
        return this.db
            .prepare(`SELECT ${HELD_COLUMNS} FROM node4_envelopes WHERE ${where}`)
            .all(...args)
            .map((row) => HeldSchema.parse(row));
    }

    // What one envelope can touch, all of its author's: itself, the envelope it names, the versions at the keys of
    // those, and the DeleteActions naming any of them.
    private neighbourhood(author: string, id: string): Map<string, HeldEnvelope> {
        const rows = new Map<string, HeldEnvelope>();
        const add = (held: HeldEnvelope | undefined): void => {
            if (held !== undefined && held.author === author) {
                rows.set(held.id, held);
            }
        };
        const seed = this.held(id);
        add(seed);
        add(seed?.names === undefined ? undefined : this.held(seed.names));
        for (const key of new Set([...rows.values()].flatMap((held) => held.key ?? []))) {
            for (const held of this.rowsWhere(`author = ? AND key = ?`, author, key)) {
                add(held);
            }
        }
        for (const held of this.rowsWhere(`author = ? AND names IN (SELECT value FROM json_each(?))`, author, JSON.stringify([...rows.keys()]))) {
            add(held);
        }
        return rows;
    }

    // Settles what `id` can touch as `stateOf` reads it: drops the content it says to drop (never a DeleteAction's), and
    // brings the index of every reference touched to the record that stands there now.
    private settle(author: string, id: string): Omit<Accepted, `stored` | `kept`> {
        const rows = this.neighbourhood(author, id);
        const state = stateOf([...rows.values()].map(versionOf));
        for (const held of rows.values()) {
            const deletedBy = state.deleted.get(held.id);
            const drop = deletedBy !== undefined || state.superseded.has(held.id);
            if (held.envelope !== undefined && drop && held.type !== DELETE_ACTION) {
                this.db.prepare(`UPDATE node4_envelopes SET envelope = ?, husk = 1, deletedBy = ? WHERE id = ?`).run(canonicalJson(huskOf(held.envelope)), deletedBy ?? null, held.id);
            } else if (held.husk && deletedBy !== undefined && held.deletedBy === undefined) {
                this.db.prepare(`UPDATE node4_envelopes SET deletedBy = ? WHERE id = ?`).run(deletedBy, held.id);
            }
            if (deletedBy !== undefined) {
                // A delivery a shelter holds for one of its authors goes with it.
                this.db.prepare(`DELETE FROM node4_inbox WHERE id = ?`).run(held.id);
            }
        }
        const refs = [...new Set([...rows.values()].map(refOf))];
        const replaced = refs.flatMap((ref) => this.edgesAt(ref));
        for (const ref of refs) {
            this.reindex(author, ref, state.live.get(ref));
        }
        return { replaced, touched: refs };
    }

    // The head of a device key: the highest count this node verified on the public lane.
    private raise(author: string, signer: string, lane: Lane, n: number): void {
        if (lane === `public`) {
            this.db.prepare(`INSERT INTO node4_heads(author, signer, max) VALUES (?, ?, ?) ON CONFLICT(author, signer) DO UPDATE SET max = MAX(max, excluded.max)`).run(author, signer, n);
        }
    }

    // The latest version at a record key as this node holds it: a record, or the DeleteAction that took it down.
    current(author: string, key: string): HeldEnvelope | undefined {
        return this.rowsWhere(`author = ? AND key = ? AND husk = 0 ORDER BY at DESC, id DESC LIMIT 1`, author, key)[0];
    }

    // The record a key holds now: its latest version, when that is a public record and no DeleteAction.
    currentRecord(author: string, key: string): (HeldEnvelope & { readonly record: NetworkRecord }) | undefined {
        const current = this.current(author, key);
        const record = current?.envelope?.record;
        return current === undefined || record === undefined || isDeleteAction(record) ? undefined : { ...current, record };
    }

    // The record that stands at a reference (`inp://<author>/<Type>/<rkey>`, or a one-off's `inp://<author>/<envelope id>`).
    standing(ref: string): (HeldEnvelope & { readonly record: NetworkRecord }) | undefined {
        const parsed = parseReference(ref);
        if (parsed?.kind === `record`) {
            return this.currentRecord(parsed.author, parsed.key);
        }
        const held = parsed?.kind === `envelope` ? this.held(parsed.id) : undefined;
        const record = held?.envelope?.record;
        // A one-off a DeleteAction names stands no more, even when it is kept whole (a consensus-tier record).
        return held === undefined || held.key !== undefined || record === undefined || isDeleteAction(record) || this.deletionNaming(held.author, held.id) ? undefined : { ...held, record };
    }

    // Whether this node ever held a version at an author's record key.
    holdsKey(author: string, key: string): boolean {
        return this.db.prepare(`SELECT 1 FROM node4_envelopes WHERE author = ? AND key = ? LIMIT 1`).get(author, key) !== undefined;
    }

    // Whether a DeleteAction this node holds names this envelope of its author.
    deletionNaming(author: string, id: string): boolean {
        return this.db.prepare(`SELECT 1 FROM node4_envelopes WHERE author = ? AND names = ? LIMIT 1`).get(author, id) !== undefined;
    }

    // What this node serves for counts from..to of one device key on a lane: every envelope it holds there, whole or as
    // its husk (two at one count are both served).
    served(author: string, signer: string, lane: Lane, from: number, to: number): ServedEnvelope[] {
        return this.rowsWhere(`author = ? AND signer = ? AND lane = ? AND n >= ? AND n <= ? ORDER BY n, id`, author, signer, lane, from, to).map((held) => held.served);
    }

    // Envelopes by id, whatever their author: each whole, or its husk.
    byIds(ids: readonly string[]): ServedEnvelope[] {
        return ids.flatMap((id) => this.held(id)?.served ?? []);
    }

    // The counts held of a device key on the public lane, envelopes and husks alike.
    heldCounts(author: string, signer: string): number[] {
        return this.db
            .prepare(`SELECT DISTINCT n FROM node4_envelopes WHERE author = ? AND signer = ? AND lane = 'public' ORDER BY n`)
            .all(author, signer)
            .map((row) => z.object({ n: z.number() }).parse(row).n);
    }

    // An author's heads here: per device key, the highest count verified and the counts held up to it.
    heads(author: string): AuthorHeads {
        const keys = this.db
            .prepare(`SELECT signer, max FROM node4_heads WHERE author = ? ORDER BY signer LIMIT 64`)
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
            .prepare(`SELECT author, COUNT(*) AS count FROM node4_envelopes GROUP BY author ORDER BY count DESC, author`)
            .all()
            .map((row) => z.object({ author: z.string() }).parse(row).author);
        return first === undefined ? all : [first, ...all.filter((author) => author !== first)];
    }

    // The languages an author's records that stand say they are in, as the index keeps them.
    currentLanguages(author: string): string[] {
        return this.db
            .prepare(`SELECT DISTINCT lang FROM node4_texts WHERE author = ? AND lang IS NOT NULL AND length(lang) BETWEEN 2 AND 35 ORDER BY lang LIMIT 16`)
            .all(author)
            .map((row) => z.object({ lang: z.string() }).parse(row).lang);
    }

    // The record types an author's public records that stand hold here, its catalog left out: what DataCatalog/self lists.
    currentTypes(author: string): string[] {
        return this.db
            .prepare(`SELECT DISTINCT e.type AS type FROM node4_envelopes e WHERE e.author = ? AND ${STANDS} AND e.type <> 'DataCatalog' ORDER BY e.type`)
            .all(author)
            .map((row) => z.object({ type: z.string() }).parse(row).type);
    }

    // An author's public records that stand, of these types, newest first: what a follower counts co-signatures over.
    currentRecords(author: string, types: readonly string[], limit: number): HeldEnvelope[] {
        return this.rowsWhere(`id IN (SELECT e.id FROM node4_envelopes e WHERE e.author = ? AND ${STANDS} AND e.type IN (SELECT value FROM json_each(?))) ORDER BY at DESC LIMIT ?`, author, JSON.stringify(types), limit);
    }

    // The next count a device key takes on a lane: one past every count it is known to have used here.
    nextCount(author: string, signer: string, lane: Lane): number {
        const row = this.db.prepare(`SELECT MAX(n) AS n FROM node4_envelopes WHERE author = ? AND signer = ? AND lane = ?`).get(author, signer, lane);
        return (z.object({ n: z.number().nullable() }).parse(row).n ?? 0) + 1;
    }

    // The last count a device key used on a lane, 0 for none: what a key that leaves keeps.
    lastCount(author: string, signer: string, lane: Lane): number {
        return this.nextCount(author, signer, lane) - 1;
    }

    // The latest signed time among an author's envelopes, so a device's next one is never earlier.
    lastAt(author: string): string | undefined {
        const row = this.db.prepare(`SELECT MAX(at) AS at FROM node4_envelopes WHERE author = ?`).get(author);
        return z.object({ at: z.string().nullable() }).parse(row).at ?? undefined;
    }

    // Two different envelopes at one count of one key and lane: both kept, the key flagged (heads.ts duplicateCounts).
    duplicates(author: string): DuplicateCount[] {
        return this.db
            .prepare(`SELECT signer, lane, n, group_concat(id) AS ids FROM node4_envelopes WHERE author = ? GROUP BY signer, lane, n HAVING COUNT(*) > 1 ORDER BY signer, n LIMIT 256`)
            .all(author)
            .map((row) => {
                const parsed = z.object({ signer: z.string(), lane: z.enum([`public`, `sealed`]), n: z.number(), ids: z.string() }).parse(row);
                return { author, signer: parsed.signer, lane: parsed.lane, n: parsed.n, ids: parsed.ids.split(`,`).toSorted() };
            });
    }

    // How many of an author's envelopes `newest` can list: all but the catalog the node writes by itself.
    listedCount(author: string): number {
        return Count.parse(this.db.prepare(`SELECT COUNT(*) AS count FROM node4_envelopes WHERE author = ? AND COALESCE(type, '') <> 'DataCatalog'`).get(author)).count;
    }

    // An author's newest envelopes, its catalog left out, each with whether it is what its reference holds now (the
    // latest version at its key, or a one-off that stands).
    newest(author: string, limit: number): (HeldEnvelope & { readonly current: boolean })[] {
        return this.rowsWhere(`author = ? AND COALESCE(type, '') <> 'DataCatalog' ORDER BY receivedAt DESC, at DESC, id DESC LIMIT ?`, author, limit).map((held) => ({
            ...held,
            current: !held.husk && (held.key === undefined ? held.names === undefined && held.type !== undefined : this.current(author, held.key)?.id === held.id),
        }));
    }

    // The references of an author whose record may have changed since a time: those envelopes received since stand at or
    // take down (a DeleteAction naming an envelope, the reference of that envelope).
    touchedSince(author: string, since: number): string[] {
        const refs = new Set<string>();
        for (const held of this.rowsWhere(`author = ? AND receivedAt >= ? ORDER BY receivedAt, id LIMIT 10000`, author, since)) {
            if (held.names !== undefined) {
                const named = this.held(held.names);
                refs.add(named === undefined ? envelopeRef(author, held.names) : refOf(named));
            } else if (held.key !== undefined || held.type !== undefined) {
                refs.add(refOf(held));
            }
        }
        return [...refs];
    }

    // What changes when anything is taken: a catalog page signed over an older version is signed again.
    version(): string {
        const row = this.db.prepare(`SELECT (SELECT COUNT(*) FROM node4_envelopes) AS envelopes, (SELECT COUNT(*) FROM node4_envelopes WHERE husk = 1) AS husks, (SELECT COUNT(*) FROM node4_statements) AS statements`).get();
        const counts = z.object({ envelopes: z.number(), husks: z.number(), statements: z.number() }).parse(row);
        return `${counts.envelopes}.${counts.husks}.${counts.statements}`;
    }

    // ---- key sets (key-sets.ts decides what is kept)

    // An author's statements as held, in the order the keys door serves them.
    statements(author: string): KeyStatement[] {
        return this.db
            .prepare(`SELECT statement FROM node4_statements WHERE author = ? ORDER BY ord, id`)
            .all(author)
            .map((row) => KeyStatementSchema.parse(JSON.parse(z.object({ statement: z.string() }).parse(row).statement)));
    }

    // An author's statements as key-sets.ts settled them, in the order given: these kept, each as the copy given (which
    // key-sets.ts chose: the one whose signature verified, else the one held), any other held before dropped. The new
    // ones are told to the stream. How many were new.
    keepStatements(author: string, kept: readonly KeyStatement[], at: number): number {
        const added = this.transaction(() => {
            const ids = kept.map(statementId);
            this.db.prepare(`DELETE FROM node4_statements WHERE author = ? AND id NOT IN (SELECT value FROM json_each(?))`).run(author, JSON.stringify(ids));
            return kept.filter((statement, ord) => {
                const id = ids[ord] ?? ``;
                const copy = canonicalJson(statement);
                const result = this.db.prepare(`INSERT OR IGNORE INTO node4_statements(author, id, statement, ord, receivedAt) VALUES (?, ?, ?, ?, ?)`).run(author, id, copy, ord, at);
                if (result.changes === 0) {
                    this.db.prepare(`UPDATE node4_statements SET ord = ?, statement = ? WHERE author = ? AND id = ? AND (ord <> ? OR statement <> ?)`).run(ord, copy, author, id, ord, copy);
                }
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
        const row = this.db.prepare(`SELECT author FROM node4_self WHERE id = 1`).get();
        return row === undefined ? undefined : z.object({ author: z.string() }).parse(row).author;
    }

    setSelf(author: string, inception: KeyStatement, at: number): void {
        this.transaction(() => {
            this.db.prepare(`INSERT INTO node4_self(id, author, createdAt) VALUES (1, ?, ?)`).run(author, at);
            this.keepStatements(author, [inception], at);
        });
    }

    // ---- where an author's own node answers

    bindLocator(author: string, host: string, at: number): void {
        this.db.prepare(`INSERT INTO node4_locators(author, host, boundAt) VALUES (?, ?, ?) ON CONFLICT(author, host) DO UPDATE SET boundAt = excluded.boundAt`).run(author, host, at);
    }

    locators(author: string): string[] {
        return this.db
            .prepare(`SELECT host FROM node4_locators WHERE author = ? ORDER BY boundAt DESC LIMIT 8`)
            .all(author)
            .map((row) => z.object({ host: z.string() }).parse(row).host);
    }
}
