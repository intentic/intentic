import type { TxtAnswer } from "@intentic/sandbox-contract/s2s";
import { createGuardedGet, type GuardedAnswer, type GuardedGet } from "../../net/public.js";
import { parseBluesky } from "../bridges/bluesky.js";
import type { NetworkRecord } from "../records.js";
import { type AtprotoDeps, parseAtUri, reverifyAtproto, verifyAtprotoPost } from "./atproto.js";
import { readCar } from "./car.js";
import { decodeCbor, encodeCbor, isCborMap } from "./cbor.js";
import { cidOf, cidString, DAG_CBOR, parseCidString } from "./cid.js";
import { readDidDocument } from "./did.js";
import bsky from "./fixtures/bsky-app-post.json" with { type: "json" };
import { memoryIdentityCache } from "./identity-cache.js";
import { buildRepo, carOf, didDocument, highS, layerOf, postRecord, repoCar, signBytes, type TestKey, testKey } from "./repo.testing.js";

const NOW = Date.parse(`2026-12-01T12:00:00Z`);
const DID = `did:plc:abcdefghijklmnopqrstuvwx`;
const HANDLE = `alice.example.com`;
const PDS = `https://pds.example.com`;
const KEY = testKey(`secp256k1`, 1);
const COLLECTION = `app.bsky.feed.post`;
const RKEYS = Array.from({ length: 30 }, (_, index) => `3m${String(index).padStart(5, `0`)}`);
// A post deep in the tree, so its path passes through more than the root.
const RKEY = RKEYS.find((rkey) => layerOf(`${COLLECTION}/${rkey}`) === 0) ?? ``;
const URI = `at://${DID}/${COLLECTION}/${RKEY}`;

// The card the Bluesky bridge makes of an AppView post.
const appViewRecord = (post: object): NetworkRecord => {
    const [item] = parseBluesky(JSON.stringify({ feed: [{ post }] }), HANDLE);
    if (item === undefined) {
        throw new Error(`the bridge made no item`);
    }
    return item.record;
};
// The card for a generated post, as an honest AppView shows it: the signed words and time, under the DID the uri names.
const shown = (uri: string): NetworkRecord =>
    appViewRecord({ uri, cid: `x`, author: { did: uri.slice(5).split(`/`)[0], handle: HANDLE }, record: { text: `post ${uri.split(`/`).at(-1) ?? ``}`, createdAt: `2026-11-30T12:00:00.000Z` } });
const REAL = appViewRecord(bsky.appView);

const json = (value: object): GuardedAnswer => ({ status: 200, contentType: `application/json`, bytes: new TextEncoder().encode(JSON.stringify(value)) });
const car = (bytes: Uint8Array): GuardedAnswer => ({ status: 200, contentType: `application/vnd.ipld.car`, bytes });

interface World {
    readonly deps: AtprotoDeps;
    readonly asked: string[];
    readonly routes: Map<string, GuardedAnswer>;
}

// A fake network: answers by origin and path, records what was asked.
const world = (routes: Map<string, GuardedAnswer>, txt: ReadonlyMap<string, TxtAnswer> = new Map()): World => {
    const asked: string[] = [];
    const get: GuardedGet = async (url) => {
        asked.push(url);
        const { origin, pathname } = new URL(url);
        const answer = routes.get(`${origin}${pathname}`);
        if (answer === undefined) {
            throw new Error(`${origin} did not answer`);
        }
        return answer;
    };
    return { deps: { get, txt: async (name) => txt.get(name) ?? { kind: `missing` }, cache: memoryIdentityCache(), now: () => NOW }, asked, routes };
};

const records = new Map(RKEYS.map((rkey) => [`${COLLECTION}/${rkey}`, postRecord(`post ${rkey}`)]));
const repoOf = (key: TestKey = KEY, options: { did?: string; signature?: (unsigned: Uint8Array) => Uint8Array } = {}) => buildRepo({ did: options.did ?? DID, key, records, signature: options.signature });
const recordCid = (repo: ReturnType<typeof repoOf>): string => cidString(repo.records.get(`${COLLECTION}/${RKEY}`) ?? new Uint8Array());

const standard = (carBytes: Uint8Array, key: TestKey = KEY): World =>
    world(
        new Map([
            [`https://plc.directory/${DID}`, json(didDocument(DID, key, HANDLE, PDS))],
            [`${PDS}/xrpc/com.atproto.sync.getRecord`, car(carBytes)],
        ]),
        new Map([[`_atproto.${HANDLE}`, { kind: `records`, records: [[`did=${DID}`]] }]]),
    );

describe(`ATProto post verification`, () => {
    it(`verifies a post against its author's repository, on both curves`, async () => {
        for (const curve of [`secp256k1`, `p256`] as const) {
            const key = testKey(curve, 2);
            const repo = repoOf(key);
            const { deps } = standard(repoCar(repo), key);
            const { proof, original, record } = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo), handle: HANDLE }, deps);
            expect(proof).toMatchObject({ status: `verified`, scheme: `atproto-repo`, signer: DID, via: `pds.example.com`, binding: { kind: `handle`, value: HANDLE, verified: true }, checkedAt: NOW });
            expect(proof.checks).toEqual([
                { check: `content-hash`, ok: true, value: recordCid(repo) },
                { check: `repo-inclusion`, ok: true, value: `3lzzzzzzzzz22` },
                { check: `signature`, ok: true, value: key.multibase },
                { check: `handle`, ok: true, value: HANDLE },
            ]);
            expect(proof.detail).toBeUndefined();
            expect(record).toEqual({ $type: COLLECTION, createdAt: `2026-11-30T12:00:00.000Z`, text: `post ${RKEY}` });
            expect(original).toMatchObject({ uri: URI, cid: recordCid(repo), did: DID, rev: `3lzzzzzzzzz22` });
            // What is kept is the proof, not all the PDS sent: the commit, the tree nodes on the path, the record.
            const kept = readCar(new Uint8Array(Buffer.from(original?.car ?? ``, `base64`)));
            expect(kept.roots).toEqual([repo.commit]);
            expect([...kept.blocks.keys()]).toEqual(expect.arrayContaining([cidString(repo.commit), cidString(repo.root), recordCid(repo)]));
            expect(kept.blocks.size).toBeLessThan(repo.blocks.size / 2);
        }
    });

    it(`fails a record whose bytes were changed`, async () => {
        const repo = repoOf();
        const blocks = new Map(repo.blocks);
        blocks.set(recordCid(repo), encodeCbor(postRecord(`not what was signed`)));
        const { deps } = standard(repoCar({ ...repo, blocks }));
        const { proof } = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo) }, deps);
        expect(proof.status).toBe(`failed`);
        expect(proof.detail).toContain(`does not hash to its CID`);
    });

    it(`fails a commit signed by another key, and a high-S signature`, async () => {
        const repo = repoOf();
        const wrong = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo) }, standard(repoCar(repo), testKey(`secp256k1`, 9)).deps);
        expect(wrong.proof).toMatchObject({ status: `failed`, detail: `the commit's signature does not verify with the account's key` });
        expect(wrong.proof.checks).toContainEqual({ check: `signature`, ok: false, value: testKey(`secp256k1`, 9).multibase });
        const malleable = repoOf(KEY, { signature: (unsigned) => highS(KEY, signBytes(KEY, unsigned)) });
        const high = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(malleable) }, standard(repoCar(malleable)).deps);
        expect(high.proof.status).toBe(`failed`);
        expect(high.proof.checks).toContainEqual({ check: `signature`, ok: false, value: KEY.multibase });
    });

    it(`fails a proof missing a block on the tree path`, async () => {
        const repo = repoOf();
        const nodes = [...repo.blocks.keys()].filter((cid) => cid !== cidString(repo.commit) && cid !== cidString(repo.root) && ![...repo.records.values()].some((record) => cidString(record) === cid));
        const { proof } = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo) }, standard(repoCar(repo, new Set(nodes))).deps);
        expect(proof).toMatchObject({ status: `failed`, detail: `the PDS's proof is incomplete: a tree block is missing` });
        expect(proof.checks).toContainEqual({ check: `repo-inclusion`, ok: false, value: `3lzzzzzzzzz22` });
    });

    it(`fails when the repository's CID is not the one the AppView gave`, async () => {
        const repo = repoOf();
        const other = cidString(cidOf(DAG_CBOR, encodeCbor(postRecord(`an older version`))));
        const { proof } = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: other }, standard(repoCar(repo)).deps);
        expect(proof).toMatchObject({ status: `failed`, detail: `changed or deleted since it was read` });
        expect(proof.checks).toContainEqual({ check: `content-hash`, ok: false, value: recordCid(repo) });
        const gone = await verifyAtprotoPost({ uri: `at://${DID}/${COLLECTION}/3zzzzzzz`, record: shown(`at://${DID}/${COLLECTION}/3zzzzzzz`), cid: other }, standard(repoCar(repo)).deps);
        expect(gone.proof).toMatchObject({ status: `failed`, detail: `changed or deleted since it was read` });
    });

    it(`fails a commit that names another account`, async () => {
        const repo = repoOf(KEY, { did: `did:plc:zzzzzzzzzzzzzzzzzzzzzzzz` });
        const { proof } = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo) }, standard(repoCar(repo)).deps);
        expect(proof).toMatchObject({ status: `failed`, detail: `the commit is for another account (did:plc:zzzzzzzzzzzzzzzzzzzzzzzz)` });
    });

    it(`fails an oversized CAR, read through the guard`, async () => {
        const { deps } = standard(new Uint8Array());
        const get = createGuardedGet({
            fetcher: async (url) => (url.startsWith(PDS) ? new Response(new Uint8Array(1024 * 1024 + 1)) : new Response(JSON.stringify(didDocument(DID, KEY, HANDLE, PDS)))),
            hostCheck: async () => undefined,
            gapMs: 0,
        });
        const { proof } = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repoOf()) }, { ...deps, get });
        expect(proof).toMatchObject({ status: `failed`, detail: `the PDS's proof is larger than 1024 KB` });
    });

    it(`leaves a handle that does not point back only claimed, and the record verified`, async () => {
        const repo = repoOf();
        const { deps, routes } = world(new Map([
            [`https://plc.directory/${DID}`, json(didDocument(DID, KEY, HANDLE, PDS))],
            [`${PDS}/xrpc/com.atproto.sync.getRecord`, car(repoCar(repo))],
        ]));
        routes.set(`https://${HANDLE}/.well-known/atproto-did`, { status: 200, contentType: `text/plain`, bytes: new TextEncoder().encode(`did:plc:zzzzzzzzzzzzzzzzzzzzzzzz`) });
        const { proof } = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo), handle: HANDLE }, deps);
        expect(proof).toMatchObject({ status: `verified`, binding: { kind: `handle`, value: HANDLE, verified: false } });
        expect(proof.detail).toContain(`only claimed`);
        const unclaimed = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo), handle: `mallory.example.com` }, deps);
        expect(unclaimed.proof.binding).toEqual({ kind: `handle`, value: `mallory.example.com`, verified: false });
    });

    it(`is pending when the PDS cannot be reached, and failed for an unknown DID`, async () => {
        const repo = repoOf();
        const { deps, routes } = standard(repoCar(repo));
        routes.delete(`${PDS}/xrpc/com.atproto.sync.getRecord`);
        const unreachable = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo) }, deps);
        expect(unreachable.proof).toMatchObject({ status: `pending`, signer: DID });
        expect(unreachable.original).toBeUndefined();
        routes.set(`https://plc.directory/did:plc:zzzzzzzzzzzzzzzzzzzzzzzz`, { status: 404, contentType: `text/plain`, bytes: new Uint8Array() });
        const unknown = await verifyAtprotoPost({ uri: `at://did:plc:zzzzzzzzzzzzzzzzzzzzzzzz/${COLLECTION}/${RKEY}`, record: shown(`at://did:plc:zzzzzzzzzzzzzzzzzzzzzzzz/${COLLECTION}/${RKEY}`), cid: recordCid(repo) }, deps);
        expect(unknown.proof.status).toBe(`failed`);
        expect((await verifyAtprotoPost({ uri: `https://bsky.app/post`, record: shown(URI), cid: recordCid(repo) }, deps)).proof.status).toBe(`failed`);
    });

    it(`is pending, not failed, when a 200 is not what was asked for`, async () => {
        const repo = repoOf();
        const { deps, routes } = standard(repoCar(repo));
        routes.set(`${PDS}/xrpc/com.atproto.sync.getRecord`, { status: 200, contentType: `text/html`, bytes: new TextEncoder().encode(`<html>sign in to the wifi</html>`) });
        const portal = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo) }, deps);
        expect(portal.proof).toMatchObject({ status: `pending`, detail: `the PDS answered text/html where a CAR was asked for` });
        const other = world(new Map([[`https://plc.directory/${DID}`, { status: 200, contentType: `text/html`, bytes: new TextEncoder().encode(`<html></html>`) }]]));
        const notJson = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo) }, other.deps);
        expect(notJson.proof).toMatchObject({ status: `pending`, detail: expect.stringContaining(`other than JSON`) });
    });

    it(`keeps a DID document for an hour and a handle's answer for a day`, async () => {
        const repo = repoOf();
        const { deps, asked } = standard(repoCar(repo));
        await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo), handle: HANDLE }, deps);
        await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo), handle: HANDLE }, { ...deps, now: () => NOW + 30 * 60 * 1000 });
        expect(asked.filter((url) => url.startsWith(`https://plc.directory`))).toHaveLength(1);
        await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo), handle: HANDLE }, { ...deps, now: () => NOW + 2 * 60 * 60 * 1000 });
        expect(asked.filter((url) => url.startsWith(`https://plc.directory`))).toHaveLength(2);
    });

    it(`resolves a did:web at its host's well-known document`, async () => {
        const did = `did:web:alice.example.com`;
        const repo = buildRepo({ did, key: KEY, records });
        const { deps } = world(new Map([
            [`https://alice.example.com/.well-known/did.json`, json(didDocument(did, KEY, HANDLE, PDS))],
            [`${PDS}/xrpc/com.atproto.sync.getRecord`, car(repoCar(repo))],
        ]));
        const { proof } = await verifyAtprotoPost({ uri: `at://${did}/${COLLECTION}/${RKEY}`, record: shown(`at://${did}/${COLLECTION}/${RKEY}`), cid: recordCid(repo) }, deps);
        expect(proof.status).toBe(`verified`);
    });

    it(`checks a stored proof again, and says so when the key has rotated since`, async () => {
        const repo = repoOf();
        const first = standard(repoCar(repo));
        const { original } = await verifyAtprotoPost({ uri: URI, record: shown(URI), cid: recordCid(repo), handle: HANDLE }, first.deps);
        expect((await reverifyAtproto(original ?? null, first.deps, { record: shown(URI), handle: HANDLE })).status).toBe(`verified`);
        const rotated = standard(new Uint8Array(), testKey(`p256`, 7));
        const again = await reverifyAtproto(original ?? null, rotated.deps, { record: shown(URI), handle: HANDLE, previousKey: KEY.multibase });
        expect(again.status).toBe(`failed`);
        expect(again.detail).toContain(`rotated since this was read`);
        expect(again.detail).toContain(KEY.multibase.slice(0, 20));
        expect(rotated.asked.some((url) => url.includes(`getRecord`))).toBe(false);
        expect((await reverifyAtproto({ uri: URI }, first.deps, { record: shown(URI) })).status).toBe(`failed`);
    });
});

describe(`a real Bluesky post, recorded from its PDS`, () => {
    const recorded = (): World =>
        world(
            new Map([
                [`https://plc.directory/${bsky.did}`, json(bsky.didDocument)],
                [`${bsky.pds}/xrpc/com.atproto.sync.getRecord`, car(new Uint8Array(Buffer.from(bsky.car, `base64`)))],
            ]),
            new Map([[`_atproto.${bsky.handle}`, { kind: `records`, records: [[bsky.handleTxt]] }]]),
        );

    it(`reads the real DID document`, () => {
        expect(readDidDocument(bsky.didDocument, bsky.did)).toEqual({ did: bsky.did, alsoKnownAs: [`at://bsky.app`], handle: `bsky.app`, signingKey: bsky.didDocument.verificationMethod[0]?.publicKeyMultibase, pds: bsky.pds });
    });

    it(`verifies it offline: signature, tree, record CID and handle`, async () => {
        const { deps, asked } = recorded();
        const { proof, record, original } = await verifyAtprotoPost({ uri: bsky.uri, record: REAL, cid: bsky.cid, handle: bsky.handle }, deps);
        expect(proof).toMatchObject({ status: `verified`, signer: bsky.did, via: new URL(bsky.pds).host, binding: { kind: `handle`, value: `bsky.app`, verified: true } });
        expect(proof.checks.map((check) => [check.check, check.ok])).toEqual([[`content-hash`, true], [`repo-inclusion`, true], [`signature`, true], [`handle`, true]]);
        expect(record).toMatchObject({ $type: `app.bsky.feed.post` });
        expect(asked.find((url) => url.includes(`getRecord`))).toBe(`${bsky.pds}/xrpc/com.atproto.sync.getRecord?did=did%3Aplc%3Az72i7hdynmk6r22z27h6tvur&collection=app.bsky.feed.post&rkey=${parseAtUri(bsky.uri)?.rkey}`);
        expect((await reverifyAtproto(original ?? null, deps, { record: REAL, handle: bsky.handle })).status).toBe(`verified`);
    });

    it(`fails it when one bit of the real commit's signature is changed`, async () => {
        const real = readCar(new Uint8Array(Buffer.from(bsky.car, `base64`)));
        const root = cidString(real.roots[0] ?? new Uint8Array());
        const commit = decodeCbor(real.blocks.get(root) ?? new Uint8Array());
        const sig = isCborMap(commit) ? commit.get(`sig`) : undefined;
        expect(sig).toBeInstanceOf(Uint8Array);
        const forged = new Uint8Array(sig instanceof Uint8Array ? sig : []);
        forged[10] = (forged[10] ?? 0) ^ 1;
        const bytes = encodeCbor(new Map([...(isCborMap(commit) ? commit : []), [`sig`, forged]]));
        const cid = cidOf(DAG_CBOR, bytes);
        const others = [...real.blocks].filter(([key]) => key !== root).map(([key, block]) => [parseCidString(key), block] as const);
        const { deps, routes } = recorded();
        routes.set(`${bsky.pds}/xrpc/com.atproto.sync.getRecord`, car(carOf(cid, [[cid, bytes], ...others])));
        const { proof } = await verifyAtprotoPost({ uri: bsky.uri, record: REAL, cid: bsky.cid }, deps);
        expect(proof).toMatchObject({ status: `failed`, detail: `the commit's signature does not verify with the account's key` });
        expect(proof.checks).toContainEqual({ check: `signature`, ok: false, value: bsky.didDocument.verificationMethod[0]?.publicKeyMultibase });
    });
});
