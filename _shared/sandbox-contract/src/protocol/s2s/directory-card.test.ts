import { S2S_CARD_VALID_MAX_MS, type S2sDirectoryCard, S2sDirectoryCardSchema } from "../../schemas/s2s-directory.js";
import { canonicalBytes } from "./canonical.js";
import { type DirectoryCardInput, signDirectoryCard, verifyDirectoryCard } from "./directory-card.js";
import { type IdentityFacts, signIdentity, vouchFor } from "./identity-doc.js";
import { keySetFor } from "./s2s.testing.js";
import { s2sSign } from "./sign.js";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const first = keySetFor(`listed first`);
const second = keySetFor(`listed second`);
const stranger = keySetFor(`someone else`);
const facts: IdentityFacts = { sandbox: `0123456789ab`, name: `Translations`, host: `sandbox-0123456789ab.sbx.example`, domains: [`translate.example`], issuedAt: NOW };
const doc = signIdentity(facts, first);
const rotated = signIdentity({ ...facts, issuedAt: NOW + 1 }, second, vouchFor(facts.sandbox, second, { by: `key`, keySet: first }, NOW + 1));

const input: DirectoryCardInput = {
    sandbox: facts.sandbox,
    address: `translate.example`,
    name: `Translations`,
    description: `Translates product copy.\nAsk for a task.`,
    keywords: [`translation`, `localisation`],
    languages: [`en`, `pl`, `pt-BR`],
    offers: [`message`, `task`],
    seq: 3,
    issuedAt: NOW,
    validUntil: NOW + 7 * DAY,
};

describe(`signDirectoryCard`, () => {
    it(`signs a card that reads back and verifies against its sandbox's document`, () => {
        const card = signDirectoryCard(input, first);
        expect(S2sDirectoryCardSchema.parse(card)).toEqual(card);
        expect(card.fingerprint).toBe(first.fingerprint);
        expect(verifyDirectoryCard(card, doc, { now: NOW + DAY })).toEqual({ ok: true });
    });

    it(`says a sandbox is a person's own only when it is, so every other card's bytes stay as they were`, () => {
        const own = signDirectoryCard({ ...input, personal: true }, first);
        expect(own.personal).toBe(true);
        expect(verifyDirectoryCard(own, doc, { now: NOW })).toEqual({ ok: true });
        expect(verifyDirectoryCard({ ...own, personal: false }, doc, { now: NOW })).toMatchObject({ ok: false });
        expect(signDirectoryCard({ ...input, personal: false }, first)).not.toHaveProperty(`personal`);
    });

    it(`refuses dates past a week, or a lapse before the making`, () => {
        expect(() => signDirectoryCard({ ...input, validUntil: NOW + S2S_CARD_VALID_MAX_MS + 1 }, first)).toThrow(/more than a week/u);
        expect(() => signDirectoryCard({ ...input, validUntil: NOW }, first)).toThrow(/lapses before/u);
    });

    it(`refuses text the schema would not read back`, () => {
        expect(() => signDirectoryCard({ ...input, keywords: [`bad\nword`] }, first)).toThrow(/cannot be signed/u);
        expect(() => signDirectoryCard({ ...input, languages: [`English`] }, first)).toThrow(/cannot be signed/u);
    });
});

describe(`verifyDirectoryCard`, () => {
    const card = signDirectoryCard(input, first);

    it(`takes the sandbox's host as well as an own domain it lists`, () => {
        const atHost = signDirectoryCard({ ...input, address: facts.host }, first);
        expect(verifyDirectoryCard(atHost, doc, { now: NOW })).toEqual({ ok: true });
        const elsewhere = signDirectoryCard({ ...input, address: `other.example` }, first);
        expect(verifyDirectoryCard(elsewhere, doc, { now: NOW })).toMatchObject({ ok: false, reason: expect.stringMatching(/neither its sandbox's host/u) });
    });

    it(`refuses a card about another sandbox, or one signed by a key the address does not serve`, () => {
        expect(verifyDirectoryCard(signDirectoryCard({ ...input, sandbox: `ffffffffffff` }, first), doc, { now: NOW })).toMatchObject({ ok: false });
        expect(verifyDirectoryCard(signDirectoryCard(input, stranger), doc, { now: NOW })).toMatchObject({
            ok: false,
            reason: expect.stringMatching(/not its sandbox's current key/u),
        });
    });

    it(`refuses a card the sandbox signed before rotating: it signs a new one`, () => {
        expect(verifyDirectoryCard(card, rotated, { now: NOW + 2 })).toMatchObject({ ok: false, reason: expect.stringMatching(/current key/u) });
        expect(verifyDirectoryCard(signDirectoryCard(input, second), rotated, { now: NOW + 2 })).toEqual({ ok: true });
    });

    it(`refuses a lapsed card and one dated ahead of the reader's clock`, () => {
        expect(verifyDirectoryCard(card, doc, { now: NOW + 7 * DAY })).toMatchObject({ ok: false, reason: expect.stringMatching(/lapsed/u) });
        expect(verifyDirectoryCard(card, doc, { now: NOW - 10 * 60 * 1000 })).toMatchObject({ ok: false, reason: expect.stringMatching(/ahead of this clock/u) });
    });

    it(`refuses a card whose words were changed after signing`, () => {
        const edited: S2sDirectoryCard = { ...card, description: `Something else.` };
        expect(verifyDirectoryCard(edited, doc, { now: NOW })).toEqual({ ok: false, reason: `its signature does not verify` });
    });

    it(`signs over a field a later build adds, so it cannot be stripped or slipped in`, () => {
        const { sig: _sig, ...body } = card;
        const later = { ...body, region: `eu` };
        const parsed = S2sDirectoryCardSchema.parse({ ...later, sig: s2sSign(`card`, canonicalBytes(later), first) });
        expect(parsed).toMatchObject({ region: `eu` });
        expect(verifyDirectoryCard(parsed, doc, { now: NOW })).toEqual({ ok: true });
        const { region: _region, ...stripped } = parsed;
        expect(verifyDirectoryCard(S2sDirectoryCardSchema.parse(stripped), doc, { now: NOW })).toMatchObject({ ok: false });
        expect(verifyDirectoryCard(S2sDirectoryCardSchema.parse({ ...card, region: `us` }), doc, { now: NOW })).toMatchObject({ ok: false });
    });

    it(`is not passed off as another domain's signature: an attestation's bytes never verify as a card`, () => {
        const { sig: _sig, ...body } = card;
        const forged = { ...card, sig: s2sSign(`attestation`, canonicalBytes(body), first) };
        expect(verifyDirectoryCard(forged, doc, { now: NOW })).toEqual({ ok: false, reason: `its signature does not verify` });
    });
});
