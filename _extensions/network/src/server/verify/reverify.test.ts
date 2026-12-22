import { schnorr } from "@noble/curves/secp256k1.js";
import { falcon1024 } from "@noble/post-quantum/falcon.js";
import { z } from "zod";
import { type Entry, ENTRY_PURPOSE, EXTENSION_ID } from "../../log/entry.js";
import type { GuardedAnswer, GuardedGet } from "../../net/public.js";
import { atlasHash } from "../bridges/atlas.js";
import { parseBluesky } from "../bridges/bluesky.js";
import { nostrEventId } from "../bridges/nostr.js";
import { testIdentity } from "../identity.testing.js";
import type { NetworkRecord, Proof } from "../records.js";
import { verifyAtprotoPost } from "./atproto.js";
import { cidString } from "./cid.js";
import fiatjafProfile from "./fixtures/fiatjaf-kind0.json" with { type: "json" };
import { memoryIdentityCache } from "./identity-cache.js";
import { buildRepo, didDocument, layerOf, postRecord, repoCar, testKey } from "./repo.testing.js";
import { reverify, type ReverifyDeps } from "./reverify.js";

const NOW = Date.parse(`2026-12-01T12:00:00Z`);
const asJson = <T>(value: T): z.core.util.JSONType => z.json().parse(JSON.parse(JSON.stringify(value)));
const proof = (fields: Partial<Proof> & Pick<Proof, `scheme`>): Proof => ({ status: `verified`, checks: [], ...fields });
// The card an item shows; only an ATProto check compares it with what was signed.
const RECORD: NetworkRecord = { "@context": `https://schema.org`, "@type": `SocialMediaPosting`, headline: `gm`, sdPublisher: { "@type": `SoftwareApplication`, name: `intentic.network/nostr` }, isBasedOn: [`x`], keywords: [], image: [] };

const routesGet = (routes: Map<string, GuardedAnswer>): GuardedGet => async (url) => {
    const { origin, pathname } = new URL(url);
    const found = routes.get(`${origin}${pathname}`);
    if (found === undefined) {
        throw new Error(`no answer for ${url}`);
    }
    return found;
};

const depsWith = (routes = new Map<string, GuardedAnswer>(), pinned: ReverifyDeps[`pinnedIdentity`] = () => undefined): ReverifyDeps => ({
    atproto: { get: routesGet(routes), txt: async () => ({ kind: `missing` }), cache: memoryIdentityCache(), now: () => NOW },
    pinnedIdentity: pinned,
    now: () => NOW,
});

describe(`checking an item again from its original`, () => {
    it(`re-checks a Nostr event's id and signature, the real one included`, async () => {
        const secret = new Uint8Array(32).fill(3);
        const pubkey = Buffer.from(schnorr.getPublicKey(secret)).toString(`hex`);
        const unsigned = { pubkey, created_at: 1_795_800_000, kind: 1 as const, tags: [], content: `gm` };
        const id = nostrEventId(unsigned);
        const event = { ...unsigned, id, sig: Buffer.from(schnorr.sign(Buffer.from(id, `hex`), secret)).toString(`hex`) };
        const before = proof({ scheme: `nostr-schnorr`, signer: pubkey, binding: { kind: `key`, value: pubkey, verified: true }, via: `relay.example` });
        expect(await reverify({ sourceId: `s`, record: RECORD, proof: before, original: event }, depsWith())).toEqual({
            ...before,
            checks: [{ check: `content-hash`, ok: true, value: id }, { check: `signature`, ok: true, value: pubkey }],
            detail: undefined,
            checkedAt: NOW,
        });
        const altered = await reverify({ sourceId: `s`, record: RECORD, proof: before, original: { ...event, content: `gn` } }, depsWith());
        expect(altered).toMatchObject({ status: `failed`, detail: `the event's id is not the hash of its content: it was altered` });
        const real = await reverify({ sourceId: `s`, record: RECORD, proof: proof({ scheme: `nostr-schnorr` }), original: fiatjafProfile.event }, depsWith());
        expect(real.status).toBe(`verified`);
    });

    it(`re-checks an Atlas envelope's hash and Falcon-1024 signature`, async () => {
        const keys = falcon1024.keygen();
        const publicKey = Buffer.from(keys.publicKey).toString(`base64`);
        const data = { "@type": `SocialMediaPosting`, text: `Hello from Atlas.` };
        const envelope = { signature: Buffer.from(falcon1024.sign(atlasHash(data, publicKey), keys.secretKey)).toString(`base64`), data, author: { PublicKey: publicKey } };
        const verified = await reverify({ sourceId: `s`, record: RECORD, proof: proof({ scheme: `atlas-falcon1024` }), original: envelope }, depsWith());
        expect(verified).toMatchObject({ status: `verified`, signer: publicKey, checkedAt: NOW });
        expect(verified.checks).toEqual([{ check: `content-hash`, ok: true, value: Buffer.from(atlasHash(data, publicKey)).toString(`hex`) }, { check: `signature`, ok: true, value: publicKey }]);
        const altered = await reverify({ sourceId: `s`, record: RECORD, proof: proof({ scheme: `atlas-falcon1024` }), original: { ...envelope, data: { ...data, text: `Hello from someone else.` } } }, depsWith());
        expect(altered.status).toBe(`failed`);
    });

    it(`re-checks a followed sandbox's entry against the identity pinned for it`, async () => {
        const sandbox = testIdentity();
        const stranger = testIdentity(`sandbox-b.sbx.test`, `b`);
        const entry: Entry = { v: 1, seq: 0, publishedAt: `2026-11-30T12:00:00.000Z`, record: { "@context": `https://schema.org`, "@type": `SocialMediaPosting`, headline: `hi`, sdPublisher: { "@type": `SoftwareApplication`, name: EXTENSION_ID }, isBasedOn: [`x`], keywords: [], image: [], associatedMedia: [] } };
        const signed = await sandbox.sign(ENTRY_PURPOSE, asJson(entry));
        const original = asJson({ seq: 0, signed: { entry, sig: signed.sig, fingerprint: signed.fingerprint } });
        const before = proof({ scheme: `intentic-log`, signer: signed.fingerprint, binding: { kind: `sandbox`, value: `sandbox-a.sbx.test`, verified: false, level: 0 }, checks: [{ check: `signature`, ok: true }, { check: `log-inclusion`, ok: true, value: `1` }] });
        const again = await reverify({ sourceId: `peer`, record: RECORD, proof: before, original }, depsWith(new Map(), () => sandbox.current()));
        expect(again).toMatchObject({ status: `verified`, binding: before.binding, checkedAt: NOW });
        expect(again.checks).toEqual([{ check: `signature`, ok: true, value: signed.fingerprint }, { check: `log-inclusion`, ok: true, value: `1` }]);
        expect((await reverify({ sourceId: `peer`, record: RECORD, proof: before, original }, depsWith(new Map(), () => stranger.current()))).status).toBe(`failed`);
        expect((await reverify({ sourceId: `peer`, record: RECORD, proof: before, original }, depsWith())).status).toBe(`pending`);
    });

    it(`re-checks an ATProto record's stored CAR, handing on the handle and the key it was verified with`, async () => {
        const did = `did:plc:abcdefghijklmnopqrstuvwx`;
        const key = testKey(`secp256k1`, 4);
        const rkeys = Array.from({ length: 12 }, (_, index) => `3m${index}`);
        const rkey = rkeys.find((candidate) => layerOf(`app.bsky.feed.post/${candidate}`) === 0) ?? `3m0`;
        const repo = buildRepo({ did, key, records: new Map(rkeys.map((candidate) => [`app.bsky.feed.post/${candidate}`, postRecord(candidate)])) });
        const cid = cidString(repo.records.get(`app.bsky.feed.post/${rkey}`) ?? new Uint8Array());
        const document = (signing = key): GuardedAnswer => ({ status: 200, contentType: `application/json`, bytes: new TextEncoder().encode(JSON.stringify(didDocument(did, signing, `alice.example.com`))) });
        const routes = new Map([[`https://plc.directory/${did}`, document()], [`https://pds.example.com/xrpc/com.atproto.sync.getRecord`, { status: 200, contentType: `application/vnd.ipld.car`, bytes: repoCar(repo) }]]);
        const uri = `at://${did}/app.bsky.feed.post/${rkey}`;
        const [card] = parseBluesky(JSON.stringify({ feed: [{ post: { uri, cid, author: { did, handle: `alice.example.com` }, record: { text: rkey, createdAt: `2026-11-30T12:00:00.000Z` } } }] }), `alice.example.com`);
        const record = card?.record ?? RECORD;
        const first = await verifyAtprotoPost({ uri, cid, record }, depsWith(routes).atproto);
        expect(first.proof.status).toBe(`verified`);
        const item = { sourceId: `s`, record, proof: first.proof, original: asJson(first.original) };
        expect((await reverify({ ...item, record: { ...record, text: `words the author never signed` } }, depsWith(routes))).detail).toBe(`the AppView's copy differs from the author's signed record: text`);
        expect((await reverify(item, depsWith(routes))).status).toBe(`verified`);
        routes.set(`https://plc.directory/${did}`, document(testKey(`p256`, 5)));
        const rotated = await reverify(item, depsWith(routes));
        expect(rotated).toMatchObject({ status: `failed`, checkedAt: NOW });
        expect(rotated.detail).toContain(`has rotated since this was read`);
    });

    it(`leaves an https item unsigned, and an item with nothing kept pending`, async () => {
        const https = proof({ scheme: `https`, status: `unsigned`, via: `example.com` });
        expect(await reverify({ sourceId: `s`, record: RECORD, proof: https }, depsWith())).toEqual({ ...https, checkedAt: NOW });
        expect(await reverify({ sourceId: `s`, record: RECORD, proof: proof({ scheme: `nostr-schnorr` }) }, depsWith())).toMatchObject({ status: `pending`, detail: `nothing was kept to check again`, checkedAt: NOW });
        expect(await reverify({ sourceId: `s`, record: RECORD, proof: proof({ scheme: `nostr-schnorr` }), original: { not: `an event` } }, depsWith())).toMatchObject({ status: `failed`, detail: `the stored original is unreadable` });
    });
});
