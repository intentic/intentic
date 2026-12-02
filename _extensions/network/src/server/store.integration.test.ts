import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FeedOrder, FeedQuery, Item } from "../wire.js";
import { BridgeItemSchema, type BridgeItem, type Proof } from "./records.js";
import { MIGRATIONS, NetworkStore } from "./store.js";

/* THE ENVELOPE STORE: migration 5 turns the old verification columns into proofs, the feed pages by keyset in both orders
   without a duplicate or a gap (ties included), each scope and search narrows it, the counts add up, and a poll that brings
   a record back unchecked never undoes a check made out of band. */

const NOW = Date.parse(`2026-12-01T12:00:00Z`);
const dirs: string[] = [];
const freshPath = (): string => {
    const dir = mkdtempSync(join(tmpdir(), `network-store-`));
    dirs.push(dir);
    return join(dir, `network.sqlite`);
};
afterAll(() => {
    for (const dir of dirs) {
        rmSync(dir, { recursive: true, force: true });
    }
});

const UNSIGNED: Proof = { status: `unsigned`, scheme: `https`, via: `example.com`, checks: [] };
const VERIFIED: Proof = { status: `verified`, scheme: `nostr-schnorr`, signer: `ab`.repeat(32), binding: { kind: `key`, value: `ab`.repeat(32), verified: true }, checks: [{ check: `signature`, ok: true }] };
const PENDING: Proof = { status: `pending`, scheme: `atproto-repo`, signer: `did:plc:abc`, binding: { kind: `handle`, value: `ada.example`, verified: false }, via: `public.api.bsky.app`, checks: [] };

interface Facts {
    readonly type?: `SocialMediaPosting` | `Comment` | `Article` | `BlogPosting` | `CreativeWork`;
    readonly at?: string;
    readonly text?: string;
    readonly proof?: Proof;
    readonly original?: BridgeItem[`original`];
}
const envelope = (nativeId: string, facts: Facts = {}): BridgeItem =>
    BridgeItemSchema.parse({
        nativeId,
        record: {
            "@context": `https://schema.org`, "@type": facts.type ?? `SocialMediaPosting`, headline: nativeId, text: facts.text ?? `about ${nativeId}`,
            datePublished: facts.at, sdPublisher: { "@type": `SoftwareApplication`, name: `intentic.network/test` }, isBasedOn: [`test`, nativeId],
        },
        proof: facts.proof ?? UNSIGNED,
        original: facts.original,
    });

const pageAll = (store: NetworkStore, query: Partial<FeedQuery>): Item[] => {
    const all: Item[] = [];
    let cursor = query.cursor;
    for (let pages = 0; pages < 100; pages++) {
        const page = store.feed({ ...query, cursor });
        all.push(...page.items);
        if (page.next === null) {
            return all;
        }
        cursor = page.next;
    }
    throw new Error(`the feed never ended`);
};
const headlines = (items: readonly Item[]): string[] => items.map((item) => item.record.headline);

describe(`migration 5`, () => {
    it(`backfills each old item's proof from its verification columns, and keeps its curation`, () => {
        const path = freshPath();
        const old = new DatabaseSync(path);
        for (const migration of MIGRATIONS.slice(0, 4)) {
            old.exec(migration);
        }
        old.exec(`PRAGMA user_version = 4`);
        old.prepare(`INSERT INTO sources(id, kind, address, label, schemaType, createdAt) VALUES ('s', 'rss', 'https://example.com/feed', 'Example', 'Article', 0)`).run();
        const record = (headline: string): string => JSON.stringify(envelope(headline).record);
        const insert = old.prepare(`INSERT INTO items(id, sourceId, nativeId, record, type, searchText, fetchedAt, verification, verifiedBy, signingKey, score, summary, labels, curatedAt)
            VALUES (?, 's', ?, ?, 'SocialMediaPosting', ?, 1, ?, ?, ?, ?, ?, ?, ?)`);
        insert.run(`n`, `n`, record(`nostr`), `nostr`, `signature-valid`, `nostr-schnorr`, `cd`.repeat(32), 80, `Kept`, `["energy"]`, 5);
        insert.run(`a`, `a`, record(`atlas`), `atlas`, `signature-invalid`, `atlas-falcon1024`, `KEY`, null, null, `[]`, null);
        insert.run(`r`, `r`, record(`rss`), `rss`, `unsigned`, null, null, null, null, `[]`, null);
        old.close();

        const store = new NetworkStore(path);
        try {
            expect(store.item(`n`)).toMatchObject({ proof: { status: `verified`, scheme: `nostr-schnorr`, signer: `cd`.repeat(32), checks: [] }, score: 80, summary: `Kept`, labels: [`energy`], curatedAt: 5 });
            expect(store.item(`a`)?.proof).toEqual({ status: `failed`, scheme: `atlas-falcon1024`, signer: `KEY`, checks: [] });
            expect(store.item(`r`)?.proof).toEqual({ status: `unsigned`, scheme: `https`, checks: [] });
            expect(store.item(`r`)?.original).toBeUndefined();
            expect(store.source(`s`)?.icon).toBeNull();
            expect(store.feed({ scope: `signed` }).items.map((item) => item.id)).toEqual([`n`]);
            expect(store.db.prepare(`PRAGMA user_version`).get()).toEqual({ user_version: MIGRATIONS.length });
        } finally {
            store.close();
        }
    });
});

describe(`the feed`, () => {
    interface Filled {
        readonly store: NetworkStore;
        readonly sources: readonly [string, string];
    }
    const filled = (): Filled => {
        const store = new NetworkStore(freshPath());
        const a = store.add({ kind: `rss`, address: `https://a.example/feed` }, NOW).id;
        const b = store.add({ kind: `bluesky`, address: `ada.example` }, NOW).id;
        // Thirteen items over five timestamps (ties on purpose), one without a date (its fetch time counts), every type.
        const types = [`SocialMediaPosting`, `Comment`, `Article`, `BlogPosting`, `CreativeWork`] as const;
        store.ingest(a, Array.from({ length: 9 }, (_, index) => envelope(`a${index}`, { type: types[index % 5], at: `2026-11-2${index % 3}T10:00:00Z`, text: index === 4 ? `fusion power` : undefined })), NOW);
        store.ingest(b, [
            ...Array.from({ length: 3 }, (_, index) => envelope(`b${index}`, { at: `2026-11-2${index % 2}T10:00:00Z`, proof: index === 0 ? VERIFIED : UNSIGNED })),
            envelope(`undated`),
        ], NOW);
        return { store, sources: [a, b] };
    };

    it.each([`latest`, `top`] satisfies FeedOrder[])(`pages %s order to the end with nothing twice and nothing skipped, ties included`, (order) => {
        const { store } = filled();
        try {
            const items = store.search({ limit: 100 });
            const at = (headline: string) => items.find((item) => item.record.headline === headline)?.id ?? ``;
            store.curate([{ id: at(`a0`), score: 50, summary: ``, labels: [] }, { id: at(`a3`), score: 50, summary: ``, labels: [] }, { id: at(`b2`), score: 90, summary: ``, labels: [] }], NOW);
            const whole = store.feed({ order, limit: 60 });
            expect(whole.next).toBeNull();
            expect(whole.items).toHaveLength(13);
            for (const limit of [1, 3, 4, 13]) {
                expect(headlines(pageAll(store, { order, limit }))).toEqual(headlines(whole.items));
            }
            const time = (item: Item): number => item.publishedAt ?? item.fetchedAt;
            const expected = [...whole.items].sort((left, right) =>
                (order === `top` ? (right.score ?? 0) - (left.score ?? 0) : 0) || time(right) - time(left) || (right.id < left.id ? -1 : 1));
            expect(headlines(whole.items)).toEqual(headlines(expected));
            if (order === `top`) {
                expect(headlines(whole.items).slice(0, 3)).toEqual([`b2`, ...[`a0`, `a3`].sort((left, right) => (at(right) < at(left) ? -1 : 1))]);
            } else {
                expect(headlines(whole.items)[0]).toBe(`undated`);
            }
            // An item that arrives between pages shows nothing twice and pushes nothing out: it appears on a later page only
            // when it sorts after the cursor.
            const first = store.feed({ order, limit: 5 });
            store.ingest(store.sources()[0]?.id ?? ``, [envelope(`late`, { at: `2026-11-30T10:00:00Z` })], NOW);
            const rest = headlines(pageAll(store, { order, limit: 5, cursor: first.next ?? undefined }));
            expect([...headlines(first.items), ...rest.filter((headline) => headline !== `late`)]).toEqual(headlines(whole.items));
        } finally {
            store.close();
        }
    });

    it(`narrows to each scope, a topic and a search, and leaves originals out of its pages`, () => {
        const { store, sources } = filled();
        try {
            const [a, b] = sources;
            const scoped = (scope: FeedQuery[`scope`]) => headlines(store.feed({ order: `latest`, scope, limit: 60 }).items).toSorted();
            expect(scoped(`posts`)).toEqual([`a0`, `a1`, `a5`, `a6`, `b0`, `b1`, `b2`, `undated`]);
            expect(scoped(`articles`)).toEqual([`a2`, `a3`, `a7`, `a8`]);
            expect(scoped(`signed`)).toEqual([`b0`]);
            expect(scoped(`source:${b}`)).toEqual([`b0`, `b1`, `b2`, `undated`]);
            expect(scoped(`source:${a}`)).toHaveLength(9);
            const items = store.search({ limit: 100 });
            const at = (headline: string) => items.find((item) => item.record.headline === headline)?.id ?? ``;
            store.curate([{ id: at(`a1`), score: 10, summary: ``, labels: [`energy`, `ai`] }, { id: at(`b1`), score: 10, summary: ``, labels: [`energy`] }], NOW);
            expect(scoped(`topic:energy`)).toEqual([`a1`, `b1`]);
            expect(scoped(`topic:ai`)).toEqual([`a1`]);
            expect(headlines(store.feed({ q: `fusion` }).items)).toEqual([`a4`]);
            expect(headlines(store.feed({ q: `fusion`, scope: `posts` }).items)).toEqual([]);
            store.ingest(b, [envelope(`signed-original`, { proof: VERIFIED, original: { id: `e1`, sig: `00` } })], NOW);
            const paged = store.feed({ scope: `signed`, limit: 60 }).items.find((item) => item.record.headline === `signed-original`);
            expect(paged?.original).toBeUndefined();
            expect(store.item(paged?.id ?? ``)?.original).toEqual({ id: `e1`, sig: `00` });
        } finally {
            store.close();
        }
    });

    it(`refuses a cursor of the other order or one no page made`, () => {
        const { store } = filled();
        try {
            const next = store.feed({ order: `latest`, limit: 2 }).next ?? ``;
            expect(() => store.feed({ order: `top`, cursor: next })).toThrow(`not a cursor of this feed's top order`);
            expect(() => store.feed({ order: `latest`, cursor: `bm9wZQ` })).toThrow(`not a cursor`);
        } finally {
            store.close();
        }
    });

    it(`counts every scope, every source (one read nothing yet), and the most used topics first`, () => {
        const { store, sources } = filled();
        try {
            const empty = store.add({ kind: `rss`, address: `https://empty.example/feed` }, NOW).id;
            const items = store.search({ limit: 100 });
            const at = (headline: string) => items.find((item) => item.record.headline === headline)?.id ?? ``;
            store.curate([
                { id: at(`a1`), score: 1, summary: ``, labels: [`ai`, `energy`] },
                { id: at(`a2`), score: 1, summary: ``, labels: [`energy`] },
                { id: at(`b1`), score: 1, summary: ``, labels: [`energy`, `space`] },
            ], NOW);
            expect(store.counts()).toEqual({
                all: 13, posts: 8, articles: 4, signed: 1,
                sources: { [sources[0]]: 9, [sources[1]]: 4, [empty]: 0 },
                topics: [{ label: `energy`, count: 3 }, { label: `ai`, count: 1 }, { label: `space`, count: 1 }],
            });
        } finally {
            store.close();
        }
    });
});

describe(`proofs`, () => {
    it(`keeps a proof checked out of band when the next poll brings the same record unchecked`, () => {
        const store = new NetworkStore(freshPath());
        try {
            const source = store.add({ kind: `bluesky`, address: `ada.example` }, NOW).id;
            const post = (text: string) => envelope(`at://did:plc:abc/app.bsky.feed.post/1`, { text, proof: PENDING, original: { uri: `at://did:plc:abc/app.bsky.feed.post/1`, cid: `bafy1` } });
            expect(store.ingest(source, [post(`hello`)], NOW)).toBe(1);
            const [stored] = store.pendingProofs(source, 10);
            expect(stored?.original).toEqual({ uri: `at://did:plc:abc/app.bsky.feed.post/1`, cid: `bafy1` });
            const id = stored?.id ?? ``;
            store.curate([{ id, score: 70, summary: `Hi`, labels: [`greeting`] }], NOW);
            const checked: Proof = { ...PENDING, status: `verified`, binding: { kind: `handle`, value: `ada.example`, verified: true }, checks: [{ check: `repo-inclusion`, ok: true, value: `rev1` }], checkedAt: NOW };
            expect(store.setProof(id, checked, { uri: `at://did:plc:abc/app.bsky.feed.post/1`, cid: `bafy1`, proof: `car` })).toBe(true);
            expect(store.setProof(`missing`, checked)).toBe(false);
            expect(store.pendingProofs(source, 10)).toEqual([]);

            expect(store.ingest(source, [post(`hello`)], NOW)).toBe(0);
            expect(store.item(id)).toMatchObject({ proof: checked, original: { proof: `car` }, score: 70, labels: [`greeting`] });
            expect(store.feed({ scope: `signed` }).items.map((item) => item.id)).toEqual([id]);

            // A verifier's answer without an original keeps the one stored, and never touches curation.
            store.setProof(id, { ...checked, checks: [] });
            expect(store.item(id)).toMatchObject({ original: { proof: `car` }, score: 70 });

            // New words are a new record: checked again from scratch, and the curator's judgement of the old words goes.
            expect(store.ingest(source, [post(`hello, edited`)], NOW)).toBe(1);
            expect(store.item(id)).toMatchObject({ proof: PENDING, original: { cid: `bafy1` }, score: null, labels: [] });
            expect(store.feed({ scope: `signed` }).items).toEqual([]);
        } finally {
            store.close();
        }
    });

    it(`takes a changed proof on the same record without clearing curation, and keeps the coarse columns in step`, () => {
        const store = new NetworkStore(freshPath());
        try {
            const source = store.add({ kind: `nostr`, address: `ab`.repeat(32) }, NOW).id;
            const failed: Proof = { ...VERIFIED, status: `failed`, detail: `the signature does not verify against the event's key` };
            store.ingest(source, [envelope(`event`, { proof: failed })], NOW);
            const id = store.search({}).at(0)?.id ?? ``;
            expect(store.db.prepare(`SELECT verification, verifiedBy, signingKey FROM items WHERE id = ?`).get(id)).toEqual({ verification: `signature-invalid`, verifiedBy: `nostr-schnorr`, signingKey: `ab`.repeat(32) });
            store.curate([{ id, score: 40, summary: `s`, labels: [] }], NOW);
            expect(store.ingest(source, [envelope(`event`, { proof: VERIFIED, original: { id: `event` } })], NOW)).toBe(1);
            expect(store.item(id)).toMatchObject({ proof: { status: `verified` }, original: { id: `event` }, score: 40 });
            expect(store.db.prepare(`SELECT verification FROM items WHERE id = ?`).get(id)).toEqual({ verification: `signature-valid` });

            // A relay's later copy under the same event id that fails (a broken signature, or other words) replaces nothing.
            expect(store.ingest(source, [envelope(`event`, { proof: failed, original: { id: `event`, sig: `bad` } })], NOW)).toBe(0);
            expect(store.ingest(source, [envelope(`event`, { proof: failed, text: `forged words` })], NOW)).toBe(0);
            expect(store.item(id)).toMatchObject({ proof: { status: `verified` }, original: { id: `event` }, record: { text: `about event` }, score: 40 });
        } finally {
            store.close();
        }
    });

    it(`keeps a source's face and the verifiers' identity documents`, () => {
        const store = new NetworkStore(freshPath());
        try {
            const source = store.add({ kind: `rss`, address: `https://a.example/feed` }, NOW).id;
            store.setIcon(source, `https://a.example/logo.png`);
            expect(store.source(source)?.icon).toBe(`https://a.example/logo.png`);
            store.setIcon(source, null);
            expect(store.source(source)?.icon).toBeNull();
            expect(store.identity(`did:plc:abc`)).toBeUndefined();
            store.setIdentity(`did:plc:abc`, `did`, { id: `did:plc:abc`, alsoKnownAs: [`at://ada.example`] }, NOW);
            store.setIdentity(`did:plc:abc`, `did`, { id: `did:plc:abc`, alsoKnownAs: [`at://ada.other`] }, NOW + 1);
            expect(store.identity(`did:plc:abc`)).toEqual({ kind: `did`, document: { id: `did:plc:abc`, alsoKnownAs: [`at://ada.other`] }, fetchedAt: NOW + 1 });
        } finally {
            store.close();
        }
    });

    it(`prunes identity documents past the time each kind is kept`, () => {
        const store = new NetworkStore(freshPath());
        try {
            const hour = 60 * 60 * 1000;
            store.setIdentity(`did:plc:old`, `did`, {}, NOW - 2 * hour);
            store.setIdentity(`did:plc:new`, `did`, {}, NOW - hour / 2);
            store.setIdentity(`handle:old.example`, `handle`, {}, NOW - 25 * hour);
            store.setIdentity(`handle:new.example`, `handle`, {}, NOW - 23 * hour);
            store.setIdentity(`nostr-profile:kept`, `nostr-profile`, {}, NOW - 6 * 24 * hour);
            store.setIdentity(`nostr-profile:gone`, `nostr-profile`, {}, NOW - 8 * 24 * hour);
            store.setIdentity(`other:gone`, `other`, {}, NOW - 8 * 24 * hour);
            store.prune(NOW, 30, 1000);
            const kept = [`did:plc:old`, `did:plc:new`, `handle:old.example`, `handle:new.example`, `nostr-profile:kept`, `nostr-profile:gone`, `other:gone`].filter((key) => store.identity(key) !== undefined);
            expect(kept).toEqual([`did:plc:new`, `handle:new.example`, `nostr-profile:kept`]);
        } finally {
            store.close();
        }
    });
});
