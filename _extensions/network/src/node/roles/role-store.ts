import type { DatabaseSync } from "node:sqlite";
import { type DeliverySchema, EnvelopeSchema, type KeyStatement, KeyStatementSchema, type Role, ROLES, SignedCatalogPageSchema, type SignedCatalogPage } from "@intentic/network-protocol";
import { z } from "zod";
import { type HolderView, HolderViewSchema } from "../../wire.js";

/* THE ROLES' TABLES (role-schema.ts ROLES4_MIGRATION), behind one class over the extension's database: a shelter's inbox
   and the nonces of the signed requests it took, this author's shelters as it last reached them, a registry's scope, a
   guide's holders and their verified catalog pages, and a reader's spot checks. */

const Count = z.object({ count: z.number(), bytes: z.number() });
const InboxRowSchema = z.object({ seq: z.number(), id: z.string(), envelope: z.string(), statements: z.string().nullable(), receivedAt: z.number() });
const ShelterRowSchema = z.object({
    url: z.string(),
    holder: z.string().nullable(),
    held: z.number(),
    known: z.number(),
    pushedAt: z.number().nullable(),
    pulledAt: z.number().nullable(),
    pulled: z.number(),
    error: z.string().nullable(),
});
const ScopeRowSchema = z.object({ author: z.string(), why: z.string(), syncedAt: z.number().nullable(), holders: z.string(), problem: z.string().nullable() });
const GuideHolderRowSchema = z.object({
    url: z.string(),
    holder: z.string().nullable(),
    via: z.string(),
    roles: z.string(),
    addedAt: z.number(),
    fetchedAt: z.number().nullable(),
    problem: z.string().nullable(),
});
const PageRowSchema = z.object({ url: z.string(), offset: z.number(), page: z.string() });
const CheckRowSchema = z.object({ url: z.string(), author: z.string(), checkedAt: z.number(), asked: z.number(), missed: z.string() });

// One delivery as the inbox holds it.
export type HeldDelivery = z.infer<typeof DeliverySchema> & { readonly seq: number };

// This author's link to one of its shelters, as last reached.
export type ShelterState = z.infer<typeof ShelterRowSchema>;

// Why an author is in a registry's scope: this sandbox follows it, a setting names it, it is sheltered here, or a guide
// said it publishes a type or a language the registry keeps.
export type ScopeWhy = `follows` | `named` | `sheltered` | `type` | `language`;
export interface Scoped {
    readonly author: string;
    readonly why: ScopeWhy;
    readonly syncedAt: number | null;
    readonly holders: readonly HolderView[];
    readonly problem: string | null;
}

// How a guide heard of a holder.
export type HeardVia = `seed` | `announce` | `gossip`;
export interface GuideHolder {
    readonly url: string;
    readonly holder: string | null;
    readonly via: HeardVia;
    readonly roles: readonly Role[];
    readonly addedAt: number;
    readonly fetchedAt: number | null;
    readonly problem: string | null;
}

// One verified page a guide holds, with where it was read.
export interface GuidePage {
    readonly url: string;
    readonly offset: number;
    readonly page: SignedCatalogPage;
}

export interface SpotChecked {
    readonly url: string;
    readonly author: string;
    readonly checkedAt: number;
    readonly asked: number;
    readonly missed: readonly number[];
}

const HeardViaSchema = z.enum([`seed`, `announce`, `gossip`]);
const ScopeWhySchema = z.enum([`follows`, `named`, `sheltered`, `type`, `language`]);
const RolesSchema = z.array(z.enum(ROLES));

export class RoleStore {
    constructor(private readonly db: DatabaseSync) {}

    // ---- a shelter's inbox

    // A delivery held for an author until it pulls it; false when it already waits there.
    holdDelivery(recipient: string, id: string, envelope: string, statements: readonly KeyStatement[] | undefined, at: number): boolean {
        const carried = statements === undefined || statements.length === 0 ? null : JSON.stringify(statements);
        const result = this.db
            .prepare(`INSERT OR IGNORE INTO node4_inbox(recipient, id, envelope, statements, bytes, receivedAt) VALUES (?, ?, ?, ?, ?, ?)`)
            .run(recipient, id, envelope, carried, envelope.length + (carried?.length ?? 0), at);
        return result.changes > 0;
    }

    inboxSize(recipient: string): { readonly count: number; readonly bytes: number } {
        return Count.parse(this.db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM node4_inbox WHERE recipient = ?`).get(recipient));
    }

    // Deliveries waiting for an author, oldest first, after a place in the inbox.
    inboxPage(recipient: string, after: number, limit: number): HeldDelivery[] {
        return this.db
            .prepare(`SELECT seq, id, envelope, statements, receivedAt FROM node4_inbox WHERE recipient = ? AND seq > ? ORDER BY seq LIMIT ?`)
            .all(recipient, after, limit)
            .map((raw) => {
                const row = InboxRowSchema.parse(raw);
                const statements = row.statements === null ? undefined : z.array(KeyStatementSchema).parse(JSON.parse(row.statements));
                const delivery = { seq: row.seq, id: row.id, received: new Date(row.receivedAt).toISOString(), envelope: EnvelopeSchema.parse(JSON.parse(row.envelope)) };
                return statements === undefined ? delivery : { ...delivery, statements };
            });
    }

    // The deliveries an author acknowledged, dropped; how many were.
    ack(recipient: string, ids: readonly string[]): number {
        return ids.reduce((sum, id) => sum + Number(this.db.prepare(`DELETE FROM node4_inbox WHERE recipient = ? AND id = ?`).run(recipient, id).changes), 0);
    }

    // How many deliveries wait for each author.
    waiting(): Map<string, number> {
        const rows = this.db.prepare(`SELECT recipient, COUNT(*) AS count FROM node4_inbox GROUP BY recipient`).all();
        return new Map(rows.map((raw) => z.object({ recipient: z.string(), count: z.number() }).parse(raw)).map((row) => [row.recipient, row.count]));
    }

    // The bytes of an author's envelopes this node holds: what a shelter bounds per author.
    heldBytes(author: string): number {
        const row = this.db.prepare(`SELECT COALESCE(SUM(LENGTH(envelope)), 0) AS bytes FROM node4_envelopes WHERE author = ?`).get(author);
        return z.object({ bytes: z.number() }).parse(row).bytes;
    }

    // ---- the nonces of signed requests

    // Whether a request's nonce is new within the window; it is remembered for the window either way.
    takeNonce(nonce: string, now: number, windowMs: number): boolean {
        this.db.prepare(`DELETE FROM node4_nonces WHERE at < ?`).run(now - windowMs * 2);
        return this.db.prepare(`INSERT OR IGNORE INTO node4_nonces(nonce, at) VALUES (?, ?)`).run(nonce, now).changes > 0;
    }

    // ---- this author's own shelters

    shelters(): ShelterState[] {
        return this.db
            .prepare(`SELECT * FROM node4_shelters ORDER BY url`)
            .all()
            .map((row) => ShelterRowSchema.parse(row));
    }

    shelter(url: string): ShelterState | undefined {
        const row = this.db.prepare(`SELECT * FROM node4_shelters WHERE url = ?`).get(url);
        return row === undefined ? undefined : ShelterRowSchema.parse(row);
    }

    // What one push or pull found at a shelter; the fields left out keep what they were.
    reachedShelter(url: string, found: Partial<Omit<ShelterState, `url`>>): void {
        const before = this.shelter(url) ?? { url, holder: null, held: 0, known: 0, pushedAt: null, pulledAt: null, pulled: 0, error: null };
        const next = { ...before, ...found };
        this.db
            .prepare(`INSERT INTO node4_shelters(url, holder, held, known, pushedAt, pulledAt, pulled, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(url) DO UPDATE SET holder = excluded.holder, held = excluded.held, known = excluded.known, pushedAt = excluded.pushedAt,
                pulledAt = excluded.pulledAt, pulled = excluded.pulled, error = excluded.error`)
            .run(url, next.holder, next.held, next.known, next.pushedAt, next.pulledAt, next.pulled, next.error);
    }

    // Shelters no longer listed in this author's profile, forgotten.
    keepShelters(urls: readonly string[]): void {
        this.db.prepare(`DELETE FROM node4_shelters WHERE url NOT IN (SELECT value FROM json_each(?))`).run(JSON.stringify(urls));
    }

    // ---- a registry's scope

    // The authors in scope now, each with why: the rest are forgotten (their envelopes stay, as any holder's may).
    setScope(entries: readonly { readonly author: string; readonly why: ScopeWhy }[]): void {
        this.db.prepare(`DELETE FROM node4_scope WHERE author NOT IN (SELECT value FROM json_each(?))`).run(JSON.stringify(entries.map((entry) => entry.author)));
        for (const entry of entries) {
            this.db.prepare(`INSERT INTO node4_scope(author, why) VALUES (?, ?) ON CONFLICT(author) DO UPDATE SET why = excluded.why`).run(entry.author, entry.why);
        }
    }

    scoped(): Scoped[] {
        return this.db
            .prepare(`SELECT * FROM node4_scope ORDER BY author`)
            .all()
            .map((raw) => {
                const row = ScopeRowSchema.parse(raw);
                return { ...row, why: ScopeWhySchema.parse(row.why), holders: z.array(HolderViewSchema).catch([]).parse(JSON.parse(row.holders)) };
            });
    }

    synced(author: string, at: number, holders: readonly HolderView[], problem: string | null): void {
        this.db.prepare(`UPDATE node4_scope SET syncedAt = ?, holders = ?, problem = ? WHERE author = ?`).run(at, JSON.stringify(holders), problem, author);
    }

    // ---- a guide's holders and pages

    // A holder the guide heard of; one it knew already keeps how it first heard. Whether it was new.
    heard(url: string, via: HeardVia, at: number): boolean {
        return this.db.prepare(`INSERT OR IGNORE INTO guide4_holders(url, via, addedAt) VALUES (?, ?, ?)`).run(url, via, at).changes > 0;
    }

    guideKnows(url: string): boolean {
        return this.db.prepare(`SELECT 1 FROM guide4_holders WHERE url = ?`).get(url) !== undefined;
    }

    guideHolders(): GuideHolder[] {
        return this.db
            .prepare(`SELECT * FROM guide4_holders ORDER BY addedAt, url`)
            .all()
            .map((raw) => {
                const row = GuideHolderRowSchema.parse(raw);
                return { ...row, via: HeardViaSchema.parse(row.via), roles: RolesSchema.catch([]).parse(JSON.parse(row.roles)) };
            });
    }

    // A holder's catalog as read now: its verified pages replace the ones before, with the entries a search reads; or why
    // it could not be read, which leaves the pages before as they were.
    fetched(url: string, at: number, read: { readonly holder: string; readonly roles: readonly Role[]; readonly pages: readonly { readonly offset: number; readonly page: SignedCatalogPage }[] } | { readonly problem: string }): void {
        if (`problem` in read) {
            this.db.prepare(`UPDATE guide4_holders SET fetchedAt = ?, problem = ? WHERE url = ?`).run(at, read.problem, url);
            return;
        }
        this.db.prepare(`UPDATE guide4_holders SET holder = ?, roles = ?, fetchedAt = ?, problem = NULL WHERE url = ?`).run(read.holder, JSON.stringify(read.roles), at, url);
        this.db.prepare(`DELETE FROM guide4_pages WHERE url = ?`).run(url);
        this.db.prepare(`DELETE FROM guide4_entries WHERE url = ?`).run(url);
        for (const { offset, page } of read.pages) {
            this.db.prepare(`INSERT INTO guide4_pages(url, offset, page) VALUES (?, ?, ?)`).run(url, offset, JSON.stringify(page));
            for (const entry of page.catalog.authors) {
                this.db
                    .prepare(`INSERT OR REPLACE INTO guide4_entries(url, offset, author, types, languages) VALUES (?, ?, ?, ?, ?)`)
                    .run(url, offset, entry.author, JSON.stringify(entry.types ?? page.catalog.types ?? []), JSON.stringify(entry.languages ?? page.catalog.languages ?? []));
            }
        }
    }

    // The pages listing an author, a type or a language (each given one must match), at most `limit`.
    pagesFor(match: { readonly author?: string | undefined; readonly type?: string | undefined; readonly lang?: string | undefined }, limit: number): GuidePage[] {
        const where: string[] = [];
        const args: string[] = [];
        if (match.author !== undefined) {
            where.push(`e.author = ?`);
            args.push(match.author);
        }
        if (match.type !== undefined) {
            where.push(`EXISTS (SELECT 1 FROM json_each(e.types) WHERE value = ?)`);
            args.push(match.type);
        }
        if (match.lang !== undefined) {
            where.push(`EXISTS (SELECT 1 FROM json_each(e.languages) WHERE value = ?)`);
            args.push(match.lang);
        }
        return this.db
            .prepare(`SELECT DISTINCT p.url, p.offset, p.page FROM guide4_entries e JOIN guide4_pages p ON p.url = e.url AND p.offset = e.offset
                ${where.length === 0 ? `` : `WHERE ${where.join(` AND `)}`} ORDER BY p.url, p.offset LIMIT ?`)
            .all(...args, limit)
            .map((raw) => {
                const row = PageRowSchema.parse(raw);
                return { url: row.url, offset: row.offset, page: SignedCatalogPageSchema.parse(JSON.parse(row.page)) };
            });
    }

    // How many authors the pages kept of one holder list.
    authorsAt(url: string): number {
        return z.object({ count: z.number() }).parse(this.db.prepare(`SELECT COUNT(*) AS count FROM guide4_entries WHERE url = ?`).get(url)).count;
    }

    guideCounts(): { readonly holders: number; readonly pages: number; readonly authors: number } {
        const row = this.db.prepare(`SELECT (SELECT COUNT(*) FROM guide4_holders) AS holders, (SELECT COUNT(*) FROM guide4_pages) AS pages, (SELECT COUNT(DISTINCT author) FROM guide4_entries) AS authors`).get();
        return z.object({ holders: z.number(), pages: z.number(), authors: z.number() }).parse(row);
    }

    // ---- a reader's spot checks

    recordCheck(check: SpotChecked): void {
        this.db
            .prepare(`INSERT INTO node4_checks(url, author, checkedAt, asked, missed) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(url, author) DO UPDATE SET checkedAt = excluded.checkedAt, asked = excluded.asked, missed = excluded.missed`)
            .run(check.url, check.author, check.checkedAt, check.asked, JSON.stringify(check.missed));
    }

    // The last spot check of each holder for an author.
    checks(author: string): Map<string, SpotChecked> {
        const rows = this.db.prepare(`SELECT * FROM node4_checks WHERE author = ?`).all(author);
        return new Map(
            rows.map((raw) => {
                const row = CheckRowSchema.parse(raw);
                return [row.url, { ...row, missed: z.array(z.number()).parse(JSON.parse(row.missed)) }];
            }),
        );
    }

    // Holders that failed a spot check of any author: what loses rank at this reader.
    failed(): Set<string> {
        const rows = this.db.prepare(`SELECT DISTINCT url FROM node4_checks WHERE missed <> '[]'`).all();
        return new Set(rows.map((raw) => z.object({ url: z.string() }).parse(raw).url));
    }
}

