import type { TxtAnswer } from "@intentic/sandbox-contract/s2s";
import type { GuardedAnswer } from "../../net/public.js";
import type { Item } from "../../wire.js";
import { parseNostr } from "../bridges/nostr.js";
import { signNostr } from "../nostr.testing.js";
import type { BridgeItem } from "../records.js";
import { routesOf } from "../routes.js";
import { caller, carAnswer, jsonAnswer, networkHarness, routesGet } from "../service.testing.js";
import type { NetworkStore } from "../store.js";
import { cidString } from "./cid.js";
import type { AnyNostrEvent } from "./nostr-event.js";
import { buildRepo, didDocument, layerOf, postRecord, repoCar, testKey } from "./repo.testing.js";
import { verifyStored } from "./reverify.js";

/* THE VERIFIERS WIRED INTO A READ AND INTO VERIFY: the poller and the service on a fake network. A Bluesky post arrives
   pending from the AppView and leaves the same poll verified against its author's repository; a Nostr read takes its
   key's profile and the domain its NIP-05 name maps back to the key. */

const NOW = Date.parse(`2026-12-01T12:00:00Z`);
const DID = `did:plc:abcdefghijklmnopqrstuvwx`;
const HANDLE = `alice.example.com`;
const PDS = `https://pds.example.com`;
const GET_RECORD = `${PDS}/xrpc/com.atproto.sync.getRecord`;
const KEY = testKey(`secp256k1`, 11);
const COLLECTION = `app.bsky.feed.post`;
const RKEYS = Array.from({ length: 24 }, (_, index) => `3n${String(index).padStart(4, `0`)}`);
const [RKEY = ``, OTHER = ``, FORGED = ``] = RKEYS.filter((rkey) => layerOf(`${COLLECTION}/${rkey}`) === 0);
const REPO = buildRepo({ did: DID, key: KEY, records: new Map(RKEYS.map((rkey) => [`${COLLECTION}/${rkey}`, postRecord(`post ${rkey}`)])) });
const cidOfPost = (rkey: string): string => cidString(REPO.records.get(`${COLLECTION}/${rkey}`) ?? new Uint8Array());

interface WorldInput {
    readonly posts?: readonly object[];
    readonly notes?: readonly BridgeItem[];
    readonly profiles?: readonly AnyNostrEvent[];
    readonly routes: ReadonlyMap<string, GuardedAnswer>;
}
const HANDLE_TXT: TxtAnswer = { kind: `records`, records: [[`did=${DID}`]] };
const world = ({ posts = [], notes = [], profiles = [], routes }: WorldInput) => {
    const net = {
        get: routesGet(routes),
        txt: async (name: string) => (name === `_atproto.${HANDLE}` ? HANDLE_TXT : { kind: `missing` as const }),
        query: async () => [...profiles],
    };
    return networkHarness({
        now: NOW,
        http: () => ({ body: JSON.stringify({ feed: posts }) }),
        nostr: () => notes,
        checkNet: net,
        verify: (store) => (item, signal) =>
            verifyStored(item, {
                atproto: { ...net, cache: store, now: () => NOW, signal },
                pinnedIdentity: () => undefined,
                nostr: { relays: [`wss://relay.example.com`], query: net.query },
                now: () => NOW,
            }),
    });
};

const appViewPost = (rkey: string, cid: string, text = `post ${rkey}`) => ({
    post: {
        uri: `at://${DID}/${COLLECTION}/${rkey}`,
        cid,
        author: { did: DID, handle: HANDLE, displayName: `Alice` },
        record: { text, createdAt: `2026-11-30T12:00:00.000Z` },
    },
});

// The account's DID document and its repository, as plc.directory and its PDS serve them.
const repositoryRoutes = (): Map<string, GuardedAnswer> =>
    new Map([
        [`https://plc.directory/${DID}`, jsonAnswer(didDocument(DID, KEY, HANDLE, PDS))],
        [GET_RECORD, carAnswer(repoCar(REPO))],
    ]);

const byUri = (store: NetworkStore, rkey: string): Item | undefined => {
    const found = store.search({}).find((item) => item.nativeId === `at://${DID}/${COLLECTION}/${rkey}`);
    return found === undefined ? undefined : store.item(found.id);
};

describe(`the verifiers, wired into a read`, () => {
    it(`takes a Bluesky post from pending to verified in one poll, and changed or forged ones to failed, without failing the read`, async () => {
        // One post as the repository holds it, one whose CID the AppView gives for words the repository does not hold, and
        // one whose words the author never wrote.
        const { service, store } = world({
            posts: [appViewPost(RKEY, cidOfPost(RKEY)), appViewPost(OTHER, cidOfPost(RKEY)), appViewPost(FORGED, cidOfPost(FORGED), `never written`)],
            routes: repositoryRoutes(),
        });
        const source = await service.addSource({ kind: `bluesky`, address: HANDLE });
        expect(store.source(source.id)).toMatchObject({ failures: 0, lastError: null });
        const verified = byUri(store, RKEY);
        expect(verified?.proof).toMatchObject({
            status: `verified`,
            scheme: `atproto-repo`,
            signer: DID,
            via: `pds.example.com`,
            binding: { kind: `handle`, value: HANDLE, verified: true },
            checkedAt: NOW,
        });
        expect(verified?.original).toMatchObject({ uri: `at://${DID}/${COLLECTION}/${RKEY}`, did: DID, car: expect.any(String) });
        expect(byUri(store, OTHER)?.proof).toMatchObject({ status: `failed`, detail: `changed or deleted since it was read` });
        expect(byUri(store, FORGED)?.proof).toMatchObject({
            status: `failed`,
            detail: `the AppView's copy differs from the author's signed record: text`,
        });
        expect(store.pendingProofs(source.id, 25)).toEqual([]);
    });

    it(`leaves a post pending when its PDS cannot be reached, and verifies it on a press of Verify once it can`, async () => {
        const routes = repositoryRoutes();
        routes.delete(GET_RECORD);
        const { service, store } = world({ posts: [appViewPost(RKEY, cidOfPost(RKEY))], routes });
        const source = await service.addSource({ kind: `bluesky`, address: HANDLE });
        expect(store.source(source.id)).toMatchObject({ failures: 0, lastError: null });
        const pending = byUri(store, RKEY);
        expect(pending?.proof).toMatchObject({
            status: `pending`,
            binding: { kind: `handle`, value: HANDLE, verified: false },
            detail: expect.stringContaining(`could not reach the PDS`),
        });
        routes.set(GET_RECORD, carAnswer(repoCar(REPO)));
        const response = await routesOf(service, () => caller(`owner`))(
            new Request(`http://x/items/${pending?.id ?? ``}/verify`, { method: `POST` }),
        );
        expect(await response?.json()).toMatchObject({
            proof: { status: `verified`, binding: { verified: true } },
            original: { car: expect.any(String) },
        });
    });

    it.each([
        { name: `binds it to the domain its NIP-05 name maps back`, maps: true },
        { name: `leaves out a NIP-05 name its domain does not map back`, maps: false },
    ])(`names a Nostr read's author by its key's profile, and $name`, async ({ maps }) => {
        const profile = signNostr(
            0,
            JSON.stringify({ name: `ada`, display_name: `Ada L.`, picture: `https://example.com/ada.png`, nip05: `Ada@example.com` }),
        );
        const { pubkey } = profile;
        const { service, store } = world({
            notes: [parseNostr(signNostr(1, `gm`), `wss://relay.example.com`)],
            profiles: [profile],
            routes: new Map([
                [`https://example.com/.well-known/nostr.json?name=ada`, jsonAnswer({ names: { ada: maps ? pubkey : `ab`.repeat(32) } })],
            ]),
        });
        const source = await service.addSource({ kind: `nostr`, address: pubkey });
        const [item] = store.search({ source: source.id });
        const person = { "@type": `Person` as const, name: `Ada L.`, identifier: pubkey, image: `https://example.com/ada.png` };
        expect(item?.record.author).toEqual(maps ? { ...person, alternateName: `ada@example.com` } : person);
        expect(item?.proof).toMatchObject({
            status: `verified`,
            binding: maps ? { kind: `domain`, value: `example.com`, verified: true } : { kind: `key`, value: pubkey, verified: true },
        });
        expect(store.source(source.id)).toMatchObject({ icon: `https://example.com/ada.png`, failures: 0, lastError: null });
    });
});
