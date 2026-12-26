import type { TxtAnswer } from "@intentic/sandbox-contract/s2s";
import { createGuardedGet, type GuardedAnswer } from "../../net/public.js";
import { parseBluesky } from "../bridges/bluesky.js";
import type { NetworkRecord } from "../records.js";
import { carAnswer, jsonAnswer, routesGet } from "../service.testing.js";
import { type AtprotoDeps, reverifyAtproto, verifyAtprotoPost } from "./atproto.js";
import { readCar } from "./car.js";
import { decodeCbor, encodeCbor, isCborMap } from "./cbor.js";
import { cidOf, cidString, DAG_CBOR, parseCidString } from "./cid.js";
import bsky from "./fixtures/bsky-app-post.json" with { type: "json" };
import {
    buildRepo,
    carOf,
    didDocument,
    highS,
    layerOf,
    memoryIdentityCache,
    postRecord,
    repoCar,
    signBytes,
    type TestKey,
    testKey,
} from "./repo.testing.js";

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

interface World {
    readonly deps: AtprotoDeps;
    readonly asked: string[];
    readonly routes: Map<string, GuardedAnswer>;
}

// A fake network: answers by origin and path, records what was asked.
const world = (routes: Map<string, GuardedAnswer>, txt: ReadonlyMap<string, TxtAnswer> = new Map()): World => {
    const asked: string[] = [];
    return {
        deps: {
            get: routesGet(routes, asked),
            txt: async (name) => txt.get(name) ?? { kind: `missing` },
            cache: memoryIdentityCache(),
            now: () => NOW,
        },
        asked,
        routes,
    };
};

const records = new Map(RKEYS.map((rkey) => [`${COLLECTION}/${rkey}`, postRecord(`post ${rkey}`)]));
const repoOf = (key: TestKey = KEY, options: { did?: string; signature?: (unsigned: Uint8Array) => Uint8Array } = {}) => buildRepo({ did: options.did ?? DID, key, records, signature: options.signature });
const recordCid = (repo: ReturnType<typeof repoOf>): string => cidString(repo.records.get(`${COLLECTION}/${RKEY}`) ?? new Uint8Array());

const standard = (carBytes: Uint8Array, key: TestKey = KEY): World =>
    world(
        new Map([
            [`https://plc.directory/${DID}`, jsonAnswer(didDocument(DID, key, HANDLE, PDS))],
            [`${PDS}/xrpc/com.atproto.sync.getRecord`, carAnswer(carBytes)],
        ]),
        new Map([[`_atproto.${HANDLE}`, { kind: `records`, records: [[`did=${DID}`]] }]]),
    );

// Checks the post at URI as the feed holds it, against `net`.
const check = (net: World, cid: string, over: { uri?: string; handle?: string; now?: number } = {}) => {
    const uri = over.uri ?? URI;
    return verifyAtprotoPost(
        { uri, record: shown(uri.startsWith(`at://`) ? uri : URI), cid, handle: over.handle },
        { ...net.deps, now: () => over.now ?? NOW },
    );
};

describe(`ATProto post verification`, () => {
    it.each([`secp256k1`, `p256`] as const)(`verifies a post against its author's repository on %s, keeping only the proof of it`, async (curve) => {
        const key = testKey(curve, 2);
        const repo = repoOf(key);
        const { proof, original } = await check(standard(repoCar(repo), key), recordCid(repo), { handle: HANDLE });
        expect(proof).toEqual({
            status: `verified`,
            scheme: `atproto-repo`,
            signer: DID,
            via: `pds.example.com`,
            binding: { kind: `handle`, value: HANDLE, verified: true },
            checks: [
                { check: `content-hash`, ok: true, value: recordCid(repo) },
                { check: `repo-inclusion`, ok: true, value: `3lzzzzzzzzz22` },
                { check: `signature`, ok: true, value: key.multibase },
                { check: `handle`, ok: true, value: HANDLE },
            ],
            detail: undefined,
            checkedAt: NOW,
        });
        // The commit, the tree nodes on the path and the record, not all the PDS sent.
        const kept = readCar(new Uint8Array(Buffer.from(original?.car ?? ``, `base64`)));
        expect([...kept.blocks.keys()]).toEqual(expect.arrayContaining([cidString(repo.commit), cidString(repo.root), recordCid(repo)]));
        expect(kept.blocks.size).toBeLessThan(repo.blocks.size / 2);
    });

    const repo = repoOf();
    const altered = (): Uint8Array =>
        repoCar({ ...repo, blocks: new Map([...repo.blocks, [recordCid(repo), encodeCbor(postRecord(`not what was signed`))]]) });
    const malleable = repoOf(KEY, { signature: (unsigned) => highS(KEY, signBytes(KEY, unsigned)) });
    const recordCids = new Set([...repo.records.values()].map(cidString));
    const treeBelowRoot = new Set(
        [...repo.blocks.keys()].filter((cid) => cid !== cidString(repo.commit) && cid !== cidString(repo.root) && !recordCids.has(cid)),
    );
    const older = cidString(cidOf(DAG_CBOR, encodeCbor(postRecord(`an older version`))));
    it.each([
        { forged: `a record whose bytes were changed`, net: () => standard(altered()), detail: `does not hash to its CID` },
        {
            forged: `a commit signed by another key`,
            net: () => standard(repoCar(repo), testKey(`secp256k1`, 9)),
            detail: `the commit's signature does not verify with the account's key`,
            check: `signature`,
        },
        {
            forged: `a high-S signature`,
            net: () => standard(repoCar(malleable)),
            cid: recordCid(malleable),
            detail: `the commit's signature does not verify`,
            check: `signature`,
        },
        {
            forged: `a proof missing a tree block`,
            net: () => standard(repoCar(repo, treeBelowRoot)),
            detail: `a tree block is missing`,
            check: `repo-inclusion`,
        },
        {
            forged: `a commit of another account`,
            net: () => standard(repoCar(repoOf(KEY, { did: `did:plc:zzzzzzzzzzzzzzzzzzzzzzzz` }))),
            detail: `the commit is for another account (did:plc:zzzzzzzzzzzzzzzzzzzzzzzz)`,
            check: `repo-inclusion`,
        },
        {
            forged: `another version than the AppView showed`,
            net: () => standard(repoCar(repo)),
            cid: older,
            detail: `changed or deleted since it was read`,
            check: `content-hash`,
        },
        {
            forged: `a record the tree does not hold`,
            net: () => standard(repoCar(repo)),
            uri: `at://${DID}/${COLLECTION}/3zzzzzzz`,
            detail: `changed or deleted since it was read`,
            check: `repo-inclusion`,
        },
        {
            forged: `an address that is no record's`,
            net: () => standard(repoCar(repo)),
            uri: `https://bsky.app/post`,
            detail: `not an at:// record address`,
        },
    ])(`fails $forged`, async ({ net, cid = recordCid(repo), uri, detail, check: failing }) => {
        const { proof } = await check(net(), cid, { uri });
        expect(proof).toMatchObject({ status: `failed`, detail: expect.stringContaining(detail) });
        expect(proof.checks.filter((step) => !step.ok).map((step) => step.check)).toEqual(failing === undefined ? [] : [failing]);
    });

    it(`fails an oversized CAR, read through the guard`, async () => {
        const get = createGuardedGet({
            fetcher: async (url) => (url.startsWith(PDS) ? new Response(new Uint8Array(1024 * 1024 + 1)) : new Response(JSON.stringify(didDocument(DID, KEY, HANDLE, PDS)))),
            hostCheck: async () => undefined,
            gapMs: 0,
        });
        const net = standard(new Uint8Array());
        expect((await check({ ...net, deps: { ...net.deps, get } }, recordCid(repo))).proof).toMatchObject({
            status: `failed`,
            detail: `the PDS's proof is larger than 1024 KB`,
        });
    });

    it(`leaves a handle that does not point back, or the document never claimed, only claimed, and the record verified`, async () => {
        const net = world(
            new Map([
                [`https://plc.directory/${DID}`, jsonAnswer(didDocument(DID, KEY, HANDLE, PDS))],
                [`${PDS}/xrpc/com.atproto.sync.getRecord`, carAnswer(repoCar(repo))],
                [
                    `https://${HANDLE}/.well-known/atproto-did`,
                    { status: 200, contentType: `text/plain`, bytes: new TextEncoder().encode(`did:plc:zzzzzzzzzzzzzzzzzzzzzzzz`) },
                ],
            ]),
        );
        for (const handle of [HANDLE, `mallory.example.com`]) {
            const { proof } = await check(net, recordCid(repo), { handle });
            expect(proof).toMatchObject({
                status: `verified`,
                binding: { kind: `handle`, value: handle, verified: false },
                detail: expect.stringContaining(`only claimed`),
            });
        }
    });

    // A captive portal or a server down says nothing about the author: the post is checked again later, never failed.
    const html: GuardedAnswer = { status: 200, contentType: `text/html`, bytes: new TextEncoder().encode(`<html>sign in to the wifi</html>`) };
    it.each([
        {
            got: `no answer from the PDS`,
            route: `${PDS}/xrpc/com.atproto.sync.getRecord`,
            answer: undefined,
            status: `pending`,
            detail: `could not reach the PDS`,
        },
        {
            got: `a page where the CAR should be`,
            route: `${PDS}/xrpc/com.atproto.sync.getRecord`,
            answer: html,
            status: `pending`,
            detail: `where a CAR was asked for`,
        },
        {
            got: `a page where the DID document should be`,
            route: `https://plc.directory/${DID}`,
            answer: html,
            status: `pending`,
            detail: `other than JSON`,
        },
        {
            got: `a DID nobody holds`,
            route: `https://plc.directory/${DID}`,
            answer: { ...html, status: 404 },
            status: `failed`,
            detail: `unknown or deactivated`,
        },
    ])(`is $status for $got`, async ({ route, answer, status, detail }) => {
        const net = standard(repoCar(repo));
        if (answer === undefined) {
            net.routes.delete(route);
        } else {
            net.routes.set(route, answer);
        }
        expect(await check(net, recordCid(repo))).toEqual({ proof: expect.objectContaining({ status, detail: expect.stringContaining(detail) }) });
    });

    it(`keeps a DID document for an hour, and resolves a did:web at its host`, async () => {
        const did = `did:web:alice.example.com`;
        const web = buildRepo({ did, key: KEY, records });
        const net = world(
            new Map([
                [`https://alice.example.com/.well-known/did.json`, jsonAnswer(didDocument(did, KEY, HANDLE, PDS))],
                [`${PDS}/xrpc/com.atproto.sync.getRecord`, carAnswer(repoCar(web))],
            ]),
        );
        const documents = (): number => net.asked.filter((url) => url.endsWith(`did.json`)).length;
        for (const [minutes, read] of [
            [0, 1],
            [30, 1],
            [120, 2],
        ] as const) {
            expect((await check(net, recordCid(web), { uri: `at://${did}/${COLLECTION}/${RKEY}`, now: NOW + minutes * 60_000 })).proof.status).toBe(
                `verified`,
            );
            expect(documents()).toBe(read);
        }
    });

    it(`checks a stored proof again without the PDS, and says so when the key has rotated since`, async () => {
        const first = standard(repoCar(repo));
        const { original } = await check(first, recordCid(repo), { handle: HANDLE });
        expect((await reverifyAtproto(original ?? null, first.deps, { record: shown(URI), handle: HANDLE })).status).toBe(`verified`);
        const rotated = standard(new Uint8Array(), testKey(`p256`, 7));
        const again = await reverifyAtproto(original ?? null, rotated.deps, { record: shown(URI), handle: HANDLE, previousKey: KEY.multibase });
        expect(again).toMatchObject({ status: `failed`, detail: expect.stringContaining(`rotated since this was read`) });
        expect(rotated.asked.some((url) => url.includes(`getRecord`))).toBe(false);
        expect((await reverifyAtproto({ uri: URI }, first.deps, { record: shown(URI) })).status).toBe(`failed`);
    });
});

describe(`a real Bluesky post, recorded from its PDS`, () => {
    const recorded = (): World =>
        world(
            new Map([
                [`https://plc.directory/${bsky.did}`, jsonAnswer(bsky.didDocument)],
                [`${bsky.pds}/xrpc/com.atproto.sync.getRecord`, carAnswer(new Uint8Array(Buffer.from(bsky.car, `base64`)))],
            ]),
            new Map([[`_atproto.${bsky.handle}`, { kind: `records`, records: [[bsky.handleTxt]] }]]),
        );

    it(`verifies it offline: signature, tree, record CID and handle`, async () => {
        const { deps, asked } = recorded();
        const { proof, original } = await verifyAtprotoPost({ uri: bsky.uri, record: REAL, cid: bsky.cid, handle: bsky.handle }, deps);
        expect(proof).toMatchObject({
            status: `verified`,
            signer: bsky.did,
            via: new URL(bsky.pds).host,
            binding: { kind: `handle`, value: `bsky.app`, verified: true },
        });
        expect(proof.checks.map((row) => [row.check, row.ok])).toEqual([
            [`content-hash`, true],
            [`repo-inclusion`, true],
            [`signature`, true],
            [`handle`, true],
        ]);
        expect(asked.find((url) => url.includes(`getRecord`))).toBe(
            `${bsky.pds}/xrpc/com.atproto.sync.getRecord?did=did%3Aplc%3Az72i7hdynmk6r22z27h6tvur&collection=app.bsky.feed.post&rkey=${bsky.uri.split(`/`).at(-1)}`,
        );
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
        routes.set(`${bsky.pds}/xrpc/com.atproto.sync.getRecord`, carAnswer(carOf(cid, [[cid, bytes], ...others])));
        const { proof } = await verifyAtprotoPost({ uri: bsky.uri, record: REAL, cid: bsky.cid }, deps);
        expect(proof).toMatchObject({ status: `failed`, detail: `the commit's signature does not verify with the account's key` });
        expect(proof.checks).toContainEqual({ check: `signature`, ok: false, value: bsky.didDocument.verificationMethod[0]?.publicKeyMultibase });
    });
});
