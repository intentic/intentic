import { createHash } from "node:crypto";
import { schnorr } from "@noble/curves/secp256k1.js";
import type { GuardedAnswer, GuardedGet } from "../../net/public.js";
import fiatjafProfile from "./fixtures/fiatjaf-kind0.json" with { type: "json" };
import fiatjafNames from "./fixtures/fiatjaf-nostr.json" with { type: "json" };
import { memoryIdentityCache } from "./identity-cache.js";
import type { AnyNostrEvent } from "./nostr-event.js";
import { checkNip05, fetchNostrProfile, newestProfile, type NostrProfileDeps, parseNip05 } from "./nostr-profile.js";

const NOW = Date.parse(`2026-12-01T12:00:00Z`);
const FIATJAF = `3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d`;
const SECRET = new Uint8Array(32).fill(7);
const PUBKEY = Buffer.from(schnorr.getPublicKey(SECRET)).toString(`hex`);

const signed = (content: object, createdAt: number, secret = SECRET): AnyNostrEvent => {
    const pubkey = Buffer.from(schnorr.getPublicKey(secret)).toString(`hex`);
    const unsigned = { pubkey, created_at: createdAt, kind: 0 as const, tags: [], content: JSON.stringify(content) };
    const id = idOf(unsigned);
    return { ...unsigned, id, sig: Buffer.from(schnorr.sign(Buffer.from(id, `hex`), secret)).toString(`hex`) };
};
// The id as NIP-01 serializes an event.
const idOf = (event: Omit<AnyNostrEvent, `id` | `sig`>): string => createHash(`sha256`).update(JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content])).digest(`hex`);

const answer = (status: number, body: string): GuardedAnswer => ({ status, contentType: `application/json`, bytes: new TextEncoder().encode(body) });

const fakeGet = (routes: ReadonlyMap<string, GuardedAnswer>, asked: string[] = []): GuardedGet => async (url) => {
    asked.push(url);
    const found = routes.get(url);
    if (found === undefined) {
        throw new Error(`no answer for ${url}`);
    }
    return found;
};

const depsWith = (events: readonly AnyNostrEvent[], routes: ReadonlyMap<string, GuardedAnswer>, asked: string[] = []): NostrProfileDeps => ({
    relays: [`wss://relay.one.example`, `wss://relay.two.example`],
    query: async (relay) => (relay.includes(`one`) ? events : events.slice(0, 1)),
    get: fakeGet(routes, asked),
    cache: memoryIdentityCache(),
    now: () => NOW,
});

describe(`Nostr profiles`, () => {
    it(`takes the newest verified kind-0 event and checks its NIP-05 name`, async () => {
        const old = signed({ name: `old` }, 100);
        const current = signed({ name: `Ada`, display_name: `Ada L.`, picture: `https://example.com/ada.png`, nip05: `Ada@Example.com`, about: `  hi  ` }, 200);
        const forged = { ...signed({ name: `forged` }, 300), sig: old.sig };
        const routes = new Map([[`https://example.com/.well-known/nostr.json?name=ada`, answer(200, JSON.stringify({ names: { ada: PUBKEY } }))]]);
        const profile = await fetchNostrProfile(PUBKEY, depsWith([old, forged, current], routes));
        expect(profile).toMatchObject({ pubkey: PUBKEY, name: `Ada`, displayName: `Ada L.`, picture: `https://example.com/ada.png`, nip05: `Ada@Example.com`, about: `hi`, verified: true, event: current });
    });

    it(`drops a picture that is not http(s), and leaves a NIP-05 name that maps elsewhere unverified`, async () => {
        const event = signed({ name: `Bob`, picture: `javascript:alert(1)`, nip05: `bob@example.com` }, 200);
        const routes = new Map([[`https://example.com/.well-known/nostr.json?name=bob`, answer(200, JSON.stringify({ names: { bob: FIATJAF } }))]]);
        const profile = await fetchNostrProfile(PUBKEY, depsWith([event], routes));
        expect(profile).toMatchObject({ name: `Bob`, picture: undefined, verified: false });
    });

    it(`keeps a profile for a day`, async () => {
        const asked: string[] = [];
        const event = signed({ name: `Ada`, nip05: `_@example.com` }, 200);
        const routes = new Map([[`https://example.com/.well-known/nostr.json?name=_`, answer(200, JSON.stringify({ names: { _: PUBKEY } }))]]);
        const deps = depsWith([event], routes, asked);
        await fetchNostrProfile(PUBKEY, deps);
        expect(await fetchNostrProfile(PUBKEY, { ...deps, query: async () => [], now: () => NOW + 60 * 60 * 1000 })).toMatchObject({ name: `Ada`, verified: true });
        expect(asked).toHaveLength(1);
        expect(await fetchNostrProfile(PUBKEY, { ...deps, query: async () => [], now: () => NOW + 25 * 60 * 60 * 1000 })).toBeUndefined();
    });

    it(`reads NIP-05 names as the NIP writes them`, async () => {
        expect(parseNip05(`Bob@Example.COM`)).toEqual({ local: `bob`, domain: `example.com` });
        expect(parseNip05(`example.com`)).toEqual({ local: `_`, domain: `example.com` });
        expect(parseNip05(`bob@localhost`)).toBeUndefined();
        expect(parseNip05(`b o b@example.com`)).toBeUndefined();
        expect(await checkNip05(`bob@example.com`, PUBKEY, { get: fakeGet(new Map([[`https://example.com/.well-known/nostr.json?name=bob`, answer(404, ``)]])) })).toBe(false);
        expect(await checkNip05(`bob@example.com`, PUBKEY, { get: fakeGet(new Map()) })).toBe(false);
    });
});

describe(`a real Nostr profile, recorded from a relay`, () => {
    it(`verifies fiatjaf's kind-0 event and its NIP-05 name offline`, async () => {
        expect(newestProfile([fiatjafProfile.event], FIATJAF)?.id).toBe(fiatjafProfile.event.id);
        const routes = new Map([[`https://fiatjaf.com/.well-known/nostr.json?name=_`, answer(200, JSON.stringify(fiatjafNames))]]);
        const profile = await fetchNostrProfile(FIATJAF, { relays: [fiatjafProfile.relay], query: async () => [fiatjafProfile.event], get: fakeGet(routes), cache: memoryIdentityCache(), now: () => NOW });
        expect(profile).toMatchObject({ pubkey: FIATJAF, name: `fiatjaf`, nip05: `_@fiatjaf.com`, picture: `https://fiatjaf.com/static/favicon.jpg`, verified: true });
    });

    it(`refuses the real event once its content is altered`, () => {
        expect(newestProfile([{ ...fiatjafProfile.event, content: fiatjafProfile.event.content.replace(`fiatjaf`, `mallory`) }], FIATJAF)).toBeUndefined();
    });
});
