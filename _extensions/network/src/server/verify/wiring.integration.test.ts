import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCaller } from "@intentic/extension-api";
import type { TxtAnswer } from "@intentic/sandbox-contract/s2s";
import { schnorr } from "@noble/curves/secp256k1.js";
import { z } from "zod";
import type { GuardedAnswer, GuardedGet } from "../../net/public.js";
import { type Item, SettingsSchema,type RolesView } from "../../wire.js";
import { parseNostr } from "../bridges/nostr.js";
import { LogStore } from "../log-store.js";
import { testIdentity } from "../identity.testing.js";
import { createPoller, type PollVerify } from "../poller.js";
import { createPublisher } from "../publisher.js";
import type { BridgeItem } from "../records.js";
import { routesOf } from "../routes.js";
import { createService } from "../service.js";
import { NetworkStore } from "../store.js";
import type { HttpRead, Transport } from "../transport.js";
import { cidString } from "./cid.js";
import type { AnyNostrEvent } from "./nostr-event.js";
import { buildRepo, didDocument, layerOf, postRecord, repoCar, testKey } from "./repo.testing.js";
import { verifyStored } from "./reverify.js";

// The Roles tab of a sandbox that plays none.
const NO_ROLES: RolesView = {
    shelter: { on: false, authors: [], unresolved: [], limits: { authorBytes: 0, inboxCount: 0, inboxBytes: 0 } },
    registry: { on: false, types: [], languages: [], authors: [], syncedAt: null },
    guide: { on: false, holders: [], authors: 0, pages: 0, crawledAt: null },
    guides: [],
    refused: [],
};

/* THE VERIFIERS WIRED INTO A READ AND INTO VERIFY: a store, the poller and the service on a fake network. A Bluesky post
   arrives pending from the AppView and leaves the same poll verified against its author's repository; a stored proof
   tampered with afterwards fails a press of Verify; a Nostr read takes its key's profile and the domain its NIP-05 name
   maps back to the key. */

const NOW = Date.parse(`2026-12-01T12:00:00Z`);
const DID = `did:plc:abcdefghijklmnopqrstuvwx`;
const HANDLE = `alice.example.com`;
const PDS = `https://pds.example.com`;
const KEY = testKey(`secp256k1`, 11);
const COLLECTION = `app.bsky.feed.post`;
const RKEYS = Array.from({ length: 16 }, (_, index) => `3n${String(index).padStart(4, `0`)}`);
const [RKEY = ``, OTHER = ``] = RKEYS.filter((rkey) => layerOf(`${COLLECTION}/${rkey}`) === 0);
const REPO = buildRepo({ did: DID, key: KEY, records: new Map(RKEYS.map((rkey) => [`${COLLECTION}/${rkey}`, postRecord(`post ${rkey}`)])) });
const cidOfPost = (rkey: string): string => cidString(REPO.records.get(`${COLLECTION}/${rkey}`) ?? new Uint8Array());

const owner: ExtensionCaller = { kind: `person`, email: `o@example.com`, tier: `owner`, reaches: () => true, expiresAt: NOW + 60_000, assertion: `test` };
const answer = (body: object): GuardedAnswer => ({ status: 200, contentType: `application/json`, bytes: new TextEncoder().encode(JSON.stringify(body)) });
const car = (bytes: Uint8Array): GuardedAnswer => ({ status: 200, contentType: `application/vnd.ipld.car`, bytes });

interface World {
    readonly service: ReturnType<typeof createService>;
    readonly store: NetworkStore;
    readonly close: () => void;
}

interface WorldInput {
    readonly http?: string;
    readonly notes?: readonly BridgeItem[];
    readonly profiles?: readonly AnyNostrEvent[];
    readonly routes?: ReadonlyMap<string, GuardedAnswer>;
    readonly txt?: ReadonlyMap<string, TxtAnswer>;
}

// The store, poller and service as server.ts wires them, on a fake transport, a fake guarded reader and fake relays.
const world = ({ http = ``, notes = [], profiles = [], routes = new Map(), txt = new Map() }: WorldInput): World => {
    const dir = mkdtempSync(join(tmpdir(), `network-verify-`));
    const store = new NetworkStore(join(dir, `network.sqlite`));
    const transport: Transport = {
        http: async (): Promise<HttpRead> => ({ body: http, status: 200, etag: null, lastModified: null }),
        nostr: async () => [...notes],
    };
    const get: GuardedGet = async (url) => {
        const { origin, pathname } = new URL(url);
        const found = routes.get(url) ?? routes.get(`${origin}${pathname}`);
        if (found === undefined) {
            throw new Error(`${origin} did not answer`);
        }
        return found;
    };
    const checkNet: PollVerify = { get, txt: async (name) => txt.get(name) ?? { kind: `missing` }, query: async () => [...profiles] };
    const settings = async () => SettingsSchema.parse({});
    const poller = createPoller(store, transport, settings, () => NOW, undefined, checkNet);
    const verify = async (item: Item, signal: AbortSignal) =>
        verifyStored(item, { atproto: { ...checkNet, cache: store, now: () => NOW, signal }, pinnedIdentity: () => undefined, nostr: { relays: [`wss://relay.example.com`], query: checkNet.query }, now: () => NOW });
    const service = createService({
        store,
        poller,
        publisher: createPublisher({ logs: new LogStore(store.db), identity: testIdentity(), fileApproval: async () => undefined, cosignMode: async () => `offered`, authorName: async () => `A`, now: () => NOW }),
        // These suites read; the v2 log they would publish to is node/'s suites' to cover.
        node: { publish: async () => ({ kind: `unchanged`, reason: `not here` }), retract: async () => ({ kind: `unchanged`, reason: `not here` }), overview: async () => ({ size: 0, published: [], shelters: [], waiting: [] }), earlier: () => ({ v3: { size: 0, published: [] }, v2: { size: 0, published: [] } }), setShelters: async () => ({ kind: `unchanged`, reason: `not here` }), roles: async () => NO_ROLES, rolesPoll: async () => {} },
        peers: { views: () => [], release: () => undefined, discover: async () => [] },
        settings,
        startCurator: async () => `network-curate-x`,
        curatesUnasked: async () => false,
        now: () => NOW,
        log: () => undefined,
        verify,
    });
    return {
        service,
        store,
        close: () => {
            store.close();
            rmSync(dir, { recursive: true, force: true });
        },
    };
};

const appViewPost = (rkey: string, cid: string) => ({
    post: { uri: `at://${DID}/${COLLECTION}/${rkey}`, cid, author: { did: DID, handle: HANDLE, displayName: `Alice` }, record: { text: `post ${rkey}`, createdAt: `2026-11-30T12:00:00.000Z` } },
});

// The account's DID document and its repository, as plc.directory and its PDS serve them.
const repositoryRoutes = (): Map<string, GuardedAnswer> =>
    new Map([
        [`https://plc.directory/${DID}`, answer(didDocument(DID, KEY, HANDLE, PDS))],
        [`${PDS}/xrpc/com.atproto.sync.getRecord`, car(repoCar(REPO))],
    ]);
const handleTxt = new Map<string, TxtAnswer>([[`_atproto.${HANDLE}`, { kind: `records`, records: [[`did=${DID}`]] }]]);

const byUri = (store: NetworkStore, rkey: string): Item | undefined => {
    const found = store.search({}).find((item) => item.nativeId === `at://${DID}/${COLLECTION}/${rkey}`);
    return found === undefined ? undefined : store.item(found.id);
};

describe(`the verifiers, wired into a read`, () => {
    it(`takes a Bluesky post from pending to verified in one poll, and a changed one to failed, without failing the read`, async () => {
        // One post as the repository holds it, one whose CID the AppView gives for words the repository does not hold.
        const w = world({ http: JSON.stringify({ feed: [appViewPost(RKEY, cidOfPost(RKEY)), appViewPost(OTHER, cidOfPost(RKEY))] }), routes: repositoryRoutes(), txt: handleTxt });
        try {
            const source = await w.service.addSource({ kind: `bluesky`, address: HANDLE });
            expect(w.store.source(source.id)).toMatchObject({ failures: 0, lastError: null });
            const verified = byUri(w.store, RKEY);
            expect(verified?.proof).toMatchObject({ status: `verified`, scheme: `atproto-repo`, signer: DID, via: `pds.example.com`, binding: { kind: `handle`, value: HANDLE, verified: true }, checkedAt: NOW });
            expect(verified?.original).toMatchObject({ uri: `at://${DID}/${COLLECTION}/${RKEY}`, did: DID, car: expect.any(String) });
            expect(byUri(w.store, OTHER)?.proof).toMatchObject({ status: `failed`, detail: `changed or deleted since it was read` });
            expect(w.store.pendingProofs(source.id, 25)).toEqual([]);
        } finally {
            w.close();
        }
    });

    it(`fails a post in the poll when the AppView's words are not the author's`, async () => {
        const forged = { post: { ...appViewPost(RKEY, cidOfPost(RKEY)).post, record: { text: `words the author never wrote`, createdAt: `2026-11-30T12:00:00.000Z` } } };
        const w = world({ http: JSON.stringify({ feed: [forged] }), routes: repositoryRoutes(), txt: handleTxt });
        try {
            const source = await w.service.addSource({ kind: `bluesky`, address: HANDLE });
            expect(byUri(w.store, RKEY)?.proof).toMatchObject({ status: `failed`, detail: `the AppView's copy differs from the author's signed record: text` });
            expect(w.store.source(source.id)).toMatchObject({ failures: 0, lastError: null });
        } finally {
            w.close();
        }
    });

    it(`leaves a post pending when its PDS cannot be reached, and verifies it on a press of Verify once it can`, async () => {
        const routes = repositoryRoutes();
        routes.delete(`${PDS}/xrpc/com.atproto.sync.getRecord`);
        const w = world({ http: JSON.stringify({ feed: [appViewPost(RKEY, cidOfPost(RKEY))] }), routes, txt: handleTxt });
        try {
            const source = await w.service.addSource({ kind: `bluesky`, address: HANDLE });
            expect(w.store.source(source.id)).toMatchObject({ failures: 0, lastError: null });
            const pending = byUri(w.store, RKEY);
            expect(pending?.proof).toMatchObject({ status: `pending`, binding: { kind: `handle`, value: HANDLE, verified: false }, detail: expect.stringContaining(`could not reach the PDS`) });
            routes.set(`${PDS}/xrpc/com.atproto.sync.getRecord`, car(repoCar(REPO)));
            const press = routesOf(w.service, () => owner);
            const response = await press(new Request(`http://x/items/${pending?.id ?? ``}/verify`, { method: `POST` }));
            expect(await response?.json()).toMatchObject({ proof: { status: `verified`, binding: { verified: true } }, original: { car: expect.any(String) } });
        } finally {
            w.close();
        }
    });

    it(`fails Verify on a stored CAR altered after it verified`, async () => {
        const w = world({ http: JSON.stringify({ feed: [appViewPost(RKEY, cidOfPost(RKEY))] }), routes: repositoryRoutes(), txt: handleTxt });
        try {
            await w.service.addSource({ kind: `bluesky`, address: HANDLE });
            const item = byUri(w.store, RKEY);
            expect(item?.proof.status).toBe(`verified`);
            const stored = z.object({ uri: z.string(), cid: z.string(), did: z.string(), rev: z.string(), car: z.string() }).parse(item?.original);
            const tampered = Buffer.from(stored.car, `base64`);
            tampered[tampered.length - 1] = (tampered.at(-1) ?? 0) ^ 1;
            w.store.setProof(item?.id ?? ``, item?.proof ?? { status: `pending`, scheme: `atproto-repo`, checks: [] }, { ...stored, car: tampered.toString(`base64`) });
            const press = routesOf(w.service, () => owner);
            const response = await press(new Request(`http://x/items/${item?.id ?? ``}/verify`, { method: `POST` }));
            expect(response?.status).toBe(200);
            expect(await response?.json()).toMatchObject({ id: item?.id, proof: { status: `failed`, scheme: `atproto-repo`, detail: expect.stringContaining(`not a valid CAR`) } });
            expect(w.store.item(item?.id ?? ``)?.proof.status).toBe(`failed`);
        } finally {
            w.close();
        }
    });

    it(`names a Nostr read's author by its key's profile, and binds it to the domain its NIP-05 name maps back`, async () => {
        const secret = new Uint8Array(32).fill(5);
        const pubkey = Buffer.from(schnorr.getPublicKey(secret)).toString(`hex`);
        const sign = <T extends { readonly kind: number; readonly content: string }>(fields: T) => {
            const unsigned = { pubkey, created_at: 1_795_800_000, tags: [], ...fields };
            const id = createHash(`sha256`).update(JSON.stringify([0, unsigned.pubkey, unsigned.created_at, unsigned.kind, unsigned.tags, unsigned.content])).digest(`hex`);
            return { ...unsigned, id, sig: Buffer.from(schnorr.sign(Buffer.from(id, `hex`), secret)).toString(`hex`) };
        };
        const profile = sign({ kind: 0, content: JSON.stringify({ name: `ada`, display_name: `Ada L.`, picture: `https://example.com/ada.png`, nip05: `Ada@example.com` }) });
        const note = parseNostr(sign({ kind: 1 as const, content: `gm` }), `wss://relay.example.com`);
        const w = world({ notes: [note], profiles: [profile], routes: new Map([[`https://example.com/.well-known/nostr.json?name=ada`, answer({ names: { ada: pubkey } })]]) });
        try {
            const source = await w.service.addSource({ kind: `nostr`, address: pubkey });
            const [item] = w.store.search({ source: source.id });
            expect(item?.record.author).toEqual({ "@type": `Person`, name: `Ada L.`, identifier: pubkey, image: `https://example.com/ada.png`, alternateName: `ada@example.com` });
            expect(item?.proof).toMatchObject({ status: `verified`, binding: { kind: `domain`, value: `example.com`, verified: true } });
            expect(item?.proof.checks).toContainEqual({ check: `domain`, ok: true, value: `example.com` });
            expect(w.store.source(source.id)).toMatchObject({ icon: `https://example.com/ada.png`, failures: 0, lastError: null });
        } finally {
            w.close();
        }
    });

    it(`leaves out a NIP-05 name its domain does not map back to the key`, async () => {
        const secret = new Uint8Array(32).fill(7);
        const pubkey = Buffer.from(schnorr.getPublicKey(secret)).toString(`hex`);
        const sign = (kind: number, content: string) => {
            const unsigned = { pubkey, created_at: 1_795_800_000, kind, tags: [], content };
            const id = createHash(`sha256`).update(JSON.stringify([0, pubkey, unsigned.created_at, kind, unsigned.tags, content])).digest(`hex`);
            return { ...unsigned, id, sig: Buffer.from(schnorr.sign(Buffer.from(id, `hex`), secret)).toString(`hex`) };
        };
        const profile = sign(0, JSON.stringify({ name: `Bob`, nip05: `bob@nytimes.com` }));
        const note = parseNostr({ ...sign(1, `gm`), kind: 1 }, `wss://relay.example.com`);
        const w = world({ notes: [note], profiles: [profile], routes: new Map([[`https://nytimes.com/.well-known/nostr.json?name=bob`, answer({ names: { bob: `ab`.repeat(32) } })]]) });
        try {
            const source = await w.service.addSource({ kind: `nostr`, address: pubkey });
            const [item] = w.store.search({ source: source.id });
            expect(item?.record.author).toEqual({ "@type": `Person`, name: `Bob`, identifier: pubkey });
            expect(item?.proof.binding).toEqual({ kind: `key`, value: pubkey, verified: true });
        } finally {
            w.close();
        }
    });

    it(`keeps a Nostr key bound to itself when the key has no profile, and reads on`, async () => {
        const secret = new Uint8Array(32).fill(6);
        const pubkey = Buffer.from(schnorr.getPublicKey(secret)).toString(`hex`);
        const unsigned = { pubkey, created_at: 1_795_800_000, kind: 1 as const, tags: [], content: `gm` };
        const id = createHash(`sha256`).update(JSON.stringify([0, pubkey, unsigned.created_at, unsigned.kind, unsigned.tags, unsigned.content])).digest(`hex`);
        const note = parseNostr({ ...unsigned, id, sig: Buffer.from(schnorr.sign(Buffer.from(id, `hex`), secret)).toString(`hex`) }, `wss://relay.example.com`);
        const w = world({ notes: [note] });
        try {
            const source = await w.service.addSource({ kind: `nostr`, address: pubkey });
            const [item] = w.store.search({ source: source.id });
            expect(item?.proof).toMatchObject({ status: `verified`, binding: { kind: `key`, value: pubkey, verified: true } });
            expect(item?.record.author?.name).toBe(pubkey);
            expect(w.store.source(source.id)).toMatchObject({ icon: null, failures: 0 });
        } finally {
            w.close();
        }
    });
});
