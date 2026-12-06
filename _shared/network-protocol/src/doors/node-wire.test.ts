import { keyIdOf } from "../author-id.js";
import { buildCatalogPage, buildLabel, type CatalogPage, catalogHeads, checkCatalogPage, checkLabel, type Label, SignedCatalogPageSchema } from "./catalog.js";
import { buildEnvelope, huskOf } from "../envelope.js";
import { at, authorFor, keySetFor, logOf, signerFor, T0, verify } from "../identity.testing.js";
import { nextStatement, signStatement } from "../key-log.js";
import {
    AnnounceBodySchema,
    CatalogQuerySchema,
    CountsSchema,
    DeliverBodySchema,
    DOOR_MOUNT,
    EnvelopesByIdQuerySchema,
    EnvelopesPageSchema,
    EnvelopesQuerySchema,
    GuideSearchQuerySchema,
    HeadsQuerySchema,
    InboxBodySchema,
    KeysAnswerSchema,
    KeysQuerySchema,
    LabelsQuerySchema,
    PushAnswerSchema,
    PushBodySchema,
    RecordAnswerSchema,
    RecordQuerySchema,
    RefusalSchema,
    RefsQuerySchema,
    SearchQuerySchema,
    StreamQuerySchema,
} from "./node-wire.js";
import { announceSubject, buildRequest, checkPow, checkRequest, deliverySubject, solvePow } from "./request.js";

const alice = keySetFor("alice");
const shelter = keySetFor("shelter");
const ALICE_KEY = keyIdOf(alice.public.hsig) ?? "";
const SHELTER_KEY = keyIdOf(shelter.public.hsig) ?? "";
const ID = "ab".repeat(32);
const { genesis: aliceGenesis, log: aliceLog } = await authorFor(alice);
const { log: shelterLog } = await authorFor(shelter);
// An author is the hash of its inception, never a key's id.
const ALICE = aliceLog.state.author;
const SHELTER = shelterLog.state.author;
const envelope = await buildEnvelope(
    { author: ALICE, signer: ALICE_KEY, n: 1, at: at(1), record: { "@context": "https://schema.org", "@type": "SocialMediaPosting", identifier: "3l2a", text: "hi" } },
    signerFor(alice),
);
const NOW = Date.parse(T0) + 30_000;
const request = (rest: Parameters<typeof buildRequest>[0]["rest"], overrides: Partial<Parameters<typeof buildRequest>[0]> = {}) =>
    buildRequest({ method: "POST", path: "push", holder: SHELTER, author: ALICE, signer: ALICE_KEY, at: at(30), nonce: "0f".repeat(16), rest, ...overrides }, signerFor(alice));

const accepts = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown): boolean => schema.safeParse(value).success;

describe("the read doors' queries", () => {
    it("take what they name and refuse the rest", () => {
        expect(accepts(KeysQuerySchema, { author: ALICE })).toBe(true);
        expect(accepts(KeysQuerySchema, { author: "alice.example" })).toBe(false);
        expect(EnvelopesQuerySchema.parse({ author: ALICE, key: ALICE_KEY, from: "1", to: "256" })).toEqual({ author: ALICE, key: ALICE_KEY, from: 1, to: 256, lane: "public" });
        for (const bad of [
            { author: ALICE, key: ALICE_KEY, from: "5", to: "4" },
            { author: ALICE, key: ALICE_KEY, from: "1", to: "257" },
            { author: ALICE, key: ALICE_KEY, from: "0", to: "4" },
            { author: ALICE, key: ALICE_KEY, from: "1", to: "4", lane: "private" },
        ]) {
            expect(accepts(EnvelopesQuerySchema, bad)).toBe(false);
        }
        expect(EnvelopesByIdQuerySchema.parse({ ids: `${ID},${"cd".repeat(32)}` }).ids).toHaveLength(2);
        expect(accepts(EnvelopesByIdQuerySchema, { ids: `${ID},${ID}` })).toBe(false);
        expect(accepts(EnvelopesByIdQuerySchema, { ids: Array.from({ length: 65 }, (_, index) => index.toString(16).padStart(64, "0")).join(",") })).toBe(false);
        expect(accepts(HeadsQuerySchema, { authors: `${ALICE},${SHELTER}` })).toBe(true);
        expect(accepts(HeadsQuerySchema, { authors: "" })).toBe(false);
        expect(accepts(StreamQuerySchema, {})).toBe(true);
        expect(accepts(RecordQuerySchema, { author: ALICE, key: "Person/self" })).toBe(true);
        expect(accepts(RecordQuerySchema, { author: ALICE, key: "person/self" })).toBe(false);
        expect(RefsQuerySchema.parse({ target: `inp://${ALICE}/${ID}` }).limit).toBe(50);
        expect(accepts(RefsQuerySchema, { target: `inp://${ALICE}`, rel: "not a relation" })).toBe(false);
        expect(accepts(RefsQuerySchema, { target: `inp://${ALICE}`, limit: "101" })).toBe(false);
        expect(accepts(SearchQuerySchema, { q: "" })).toBe(false);
        expect(accepts(SearchQuerySchema, { q: "budget", type: "recipe" })).toBe(false);
        expect(accepts(CatalogQuerySchema, { author: ALICE })).toBe(true);
        expect(accepts(LabelsQuerySchema, { subject: "" })).toBe(false);
        expect(accepts(GuideSearchQuerySchema, { lang: "pl" })).toBe(false);
        expect(accepts(GuideSearchQuerySchema, { type: "Recipe", lang: "pl" })).toBe(true);
    });

    it("answer only within their limits", () => {
        expect(accepts(KeysAnswerSchema, { author: ALICE, statements: [aliceGenesis] })).toBe(true);
        expect(accepts(KeysAnswerSchema, { author: ALICE, statements: [{ ...aliceGenesis, sig: "nope" }] })).toBe(false);
        expect(accepts(CountsSchema, { target: `inp://${ALICE}`, counts: { "LikeAction.object": 3 } })).toBe(true);
        expect(accepts(CountsSchema, { target: `inp://${ALICE}`, counts: { like: 3 } })).toBe(false);
        expect(accepts(RefusalSchema, { error: "" })).toBe(false);
        expect(accepts(PushAnswerSchema, { accepted: [ID], refused: [{ id: ID, reason: "over quota" }] })).toBe(true);
    });

    it("serve an envelope whole or as its husk where they page envelopes, and only whole where its record is the answer", () => {
        expect(DOOR_MOUNT).toBe("/door/intentic.network/v4/");
        const husk = huskOf(envelope);
        expect(EnvelopesPageSchema.parse(JSON.parse(JSON.stringify({ envelopes: [envelope, husk] }))).envelopes).toEqual([envelope, husk]);
        expect(accepts(EnvelopesPageSchema, { envelopes: [{ erased: { author: ALICE, signer: ALICE_KEY, n: 1 }, by: ID }] })).toBe(false);
        expect(accepts(RecordAnswerSchema, { envelope })).toBe(true);
        expect(accepts(RecordAnswerSchema, { envelope: husk })).toBe(false);
    });
});

describe("the write doors' bodies", () => {
    it("push: a signed request and something to push", async () => {
        const rest = { envelopes: [envelope] };
        const signed = await request(rest);
        expect(accepts(PushBodySchema, { request: signed, ...rest })).toBe(true);
        expect(accepts(PushBodySchema, { request: await request({ envelopes: [] }), envelopes: [] })).toBe(false);
        expect(accepts(PushBodySchema, { ...rest })).toBe(false);
        expect(accepts(PushBodySchema, { request: signed, envelopes: Array.from({ length: 65 }, () => envelope) })).toBe(false);
        expect(accepts(PushBodySchema, { request: signed, envelopes: [huskOf(envelope)] })).toBe(false);
    });

    it("deliver: a recipient, an envelope and the work", () => {
        const pow = solvePow(deliverySubject({ holder: SHELTER, to: ALICE, id: ID }), 4);
        expect(accepts(DeliverBodySchema, { to: ALICE, envelope, pow })).toBe(true);
        expect(accepts(DeliverBodySchema, { to: ALICE, envelope })).toBe(false);
        expect(accepts(DeliverBodySchema, { to: "alice.example", envelope, pow })).toBe(false);
        expect(accepts(DeliverBodySchema, { to: ALICE, envelope: { ...envelope, record: undefined }, pow })).toBe(false);
    });

    it("inbox and announce", async () => {
        const rest = { ack: [ID] };
        expect(InboxBodySchema.parse({ request: await request(rest, { path: "inbox" }), ...rest }).limit).toBe(50);
        expect(accepts(InboxBodySchema, { request: await request({}, { path: "inbox" }), limit: 101 })).toBe(false);
        expect(accepts(AnnounceBodySchema, { url: "https://registry.example/door/intentic.network/v4/", pow: { nonce: "0" } })).toBe(true);
        expect(accepts(AnnounceBodySchema, { url: "http://registry.example/", pow: { nonce: "0" } })).toBe(false);
    });
});

describe("signed requests", () => {
    const rest = { envelopes: [envelope] };
    const expectation = { method: "POST" as const, path: "push", holder: SHELTER, rest, now: NOW };

    it("prove the author asked this holder, at this door, now, for exactly this body", async () => {
        const signed = await request(rest);
        expect(checkRequest(signed, expectation, aliceLog.state, verify)).toEqual({ ok: true, value: signed.request });
    });

    it("refuse another door or holder, a stale one, a swapped body, and a key not in force", async () => {
        const signed = await request(rest);
        expect(checkRequest(signed, { ...expectation, path: "inbox" }, aliceLog.state, verify).ok).toBe(false);
        expect(checkRequest(signed, { ...expectation, holder: ALICE }, aliceLog.state, verify).ok).toBe(false);
        expect(checkRequest(signed, { ...expectation, now: NOW + 10 * 60_000 }, aliceLog.state, verify)).toEqual({ ok: false, reason: "the request was signed outside the window this holder allows" });
        expect(checkRequest(signed, { ...expectation, rest: { envelopes: [] } }, aliceLog.state, verify)).toEqual({ ok: false, reason: "the request's body is not the one it signed" });
        const retire = await signStatement(nextStatement(aliceLog.state, at(5), { op: "remove", key: ALICE_KEY, upTo: 9, sealedUpTo: 0, signer: ALICE_KEY }), signerFor(alice));
        const retired = logOf(ALICE, [aliceGenesis, retire]).state;
        expect(checkRequest(signed, expectation, retired, verify)).toEqual({ ok: false, reason: "the request is signed by a key not in force" });
        expect(checkRequest({ ...signed, request: { ...signed.request, nonce: "1f".repeat(16) } }, expectation, aliceLog.state, verify)).toEqual({ ok: false, reason: "the request's signature does not verify" });
    });
});

describe("proof of work", () => {
    it("pays for one subject only", () => {
        const subject = deliverySubject({ holder: SHELTER, to: ALICE, id: ID });
        const pow = solvePow(subject, 10);
        expect(checkPow(subject, pow, 10)).toBe(true);
        expect(checkPow(deliverySubject({ holder: SHELTER, to: ALICE, id: "cd".repeat(32) }), pow, 10)).toBe(false);
        expect(checkPow(announceSubject({ holder: SHELTER, url: "https://x.example/" }), solvePow(announceSubject({ holder: SHELTER, url: "https://x.example/" }), 6), 6)).toBe(true);
    });
});

describe("catalogs and labels", () => {
    const page: CatalogPage = {
        v: 4,
        holder: SHELTER,
        signer: SHELTER_KEY,
        url: "https://shelter.example/door/intentic.network/v4/",
        roles: ["shelter", "registry"],
        at: at(60),
        pow: { deliver: 12 },
        authors: [
            {
                author: ALICE,
                keys: [
                    {
                        key: ALICE_KEY,
                        max: 57,
                        held: [
                            [1, 22],
                            [24, 57],
                        ],
                    },
                ],
                types: ["SocialMediaPosting"],
                shelter: true,
            },
        ],
    };

    it("are signed by the holder, checked against its key log, and trust nobody who forwards them", async () => {
        const signed = await buildCatalogPage(page, signerFor(shelter));
        expect(SignedCatalogPageSchema.safeParse(JSON.parse(JSON.stringify(signed))).success).toBe(true);
        expect(checkCatalogPage(signed, shelterLog.state, verify)).toEqual({ ok: true, value: page });
        expect(catalogHeads(signed.catalog)[0]?.keys[0]?.max).toBe(57);
        const inflated = { ...signed, catalog: { ...signed.catalog, authors: [{ ...page.authors[0], keys: [{ key: ALICE_KEY, max: 57, held: [[1, 57]] }] }] } };
        expect(checkCatalogPage(SignedCatalogPageSchema.parse(inflated), shelterLog.state, verify)).toEqual({ ok: false, reason: "its signature does not verify" });
        expect(checkCatalogPage(signed, aliceLog.state, verify).ok).toBe(false);
        expect(SignedCatalogPageSchema.safeParse({ ...signed, catalog: { ...signed.catalog, url: "https://shelter.example/no-slash" } }).success).toBe(false);
        expect(SignedCatalogPageSchema.safeParse({ ...signed, catalog: { ...signed.catalog, roles: [] } }).success).toBe(false);
    });

    it("may name other holders as leads for gossip, inside what was signed", async () => {
        const peers = ["https://registry.example/door/intentic.network/v4/", "https://other.example/"];
        const signed = await buildCatalogPage({ ...page, roles: ["guide"], peers }, signerFor(shelter));
        expect(checkCatalogPage(SignedCatalogPageSchema.parse(JSON.parse(JSON.stringify(signed))), shelterLog.state, verify).ok).toBe(true);
        expect(checkCatalogPage({ ...signed, catalog: { ...signed.catalog, peers: peers.slice(1) } }, shelterLog.state, verify).ok).toBe(false);
        for (const bad of [["http://registry.example/"], ["https://registry.example/no-slash"], [peers[0], peers[0]], Array.from({ length: 33 }, (_, index) => `https://r${index}.example/`)]) {
            expect(SignedCatalogPageSchema.safeParse({ ...signed, catalog: { ...signed.catalog, peers: bad } }).success).toBe(false);
        }
    });

    it("say why a holder refused something, when it chooses to", async () => {
        const label: Label = { v: 4, holder: SHELTER, signer: SHELTER_KEY, at: at(61), subject: `inp://${ALICE}/${ID}`, value: "spam", note: "bulk replies" };
        const signed = await buildLabel(label, signerFor(shelter));
        expect(checkLabel(signed, shelterLog.state, verify)).toEqual({ ok: true, value: label });
        expect(accepts(RefusalSchema, { error: "refused", label: signed })).toBe(true);
        expect(accepts(RefusalSchema, { error: "refused", label: { ...signed, label: { ...label, value: "Spam!" } } })).toBe(false);
    });
});
