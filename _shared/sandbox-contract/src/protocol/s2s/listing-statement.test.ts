import { S2sListingStatementSchema, listingPlatformOf } from "../../schemas/s2s-listing.js";
import { type IdentityFacts, signIdentity, vouchFor } from "./identity-doc.js";
import { type ListingStatementInput, signListingStatement, verifyListingStatement } from "./listing-statement.js";
import { keySetFor } from "./s2s.testing.js";

const NOW = 1_800_000_000_000;
const MINUTE = 60 * 1000;
const first = keySetFor(`listing first`);
const second = keySetFor(`listing second`);
const stranger = keySetFor(`listing stranger`);
const facts: IdentityFacts = { sandbox: `82789f4106b4`, name: `Dev`, host: `sandbox-82789f4106b4.example.com`, domains: [], issuedAt: NOW };
const doc = signIdentity(facts, first);
const rotated = signIdentity({ ...facts, issuedAt: NOW + 1 }, second, vouchFor(facts.sandbox, second, { by: `key`, keySet: first }, NOW + 1));

const consent: ListingStatementInput = {
    act: `consent`,
    sandbox: facts.sandbox,
    platform: `https://api.intentic.dev`,
    account: `Owner@Example.com`,
    issuedAt: NOW,
    validUntil: NOW + 10 * MINUTE,
};
const asPlatform = { act: `consent`, platform: `https://api.intentic.dev/`, account: `owner@example.com`, now: NOW + MINUTE } as const;

describe(`listingPlatformOf`, () => {
    it(`names a platform by its https origin, and nothing else`, () => {
        expect(listingPlatformOf(`https://api.intentic.dev/`)).toBe(`https://api.intentic.dev`);
        expect(listingPlatformOf(` https://localhost:6480 `)).toBe(`https://localhost:6480`);
        expect(listingPlatformOf(`http://api.intentic.dev`)).toBeUndefined();
        expect(listingPlatformOf(`https://user:pw@api.intentic.dev`)).toBeUndefined();
        expect(listingPlatformOf(`api.intentic.dev`)).toBeUndefined();
    });
});

describe(`signListingStatement`, () => {
    it(`signs a consent that reads back and verifies for its platform and account`, () => {
        const statement = signListingStatement(consent, first);
        expect(S2sListingStatementSchema.parse(statement)).toEqual(statement);
        expect(statement.fingerprint).toBe(first.fingerprint);
        expect(verifyListingStatement(statement, doc, asPlatform)).toEqual({ ok: true });
    });

    it(`signs a withdrawal with no account`, () => {
        const { account: _account, ...rest } = consent;
        const statement = signListingStatement({ ...rest, act: `withdraw` }, first);
        expect(statement).not.toHaveProperty(`account`);
        expect(verifyListingStatement(statement, doc, { act: `withdraw`, platform: consent.platform, now: NOW })).toEqual({ ok: true });
    });

    it(`refuses a consent naming no account, a platform with a path, or dates past ten minutes`, () => {
        const { account: _account, ...rest } = consent;
        expect(() => signListingStatement(rest, first)).toThrow(/names no account/u);
        expect(() => signListingStatement({ ...consent, platform: `https://api.intentic.dev/x` }, first)).toThrow(/cannot be signed/u);
        expect(() => signListingStatement({ ...consent, validUntil: NOW + 11 * MINUTE }, first)).toThrow(/more than ten minutes/u);
        expect(() => signListingStatement({ ...consent, validUntil: NOW }, first)).toThrow(/lapses before/u);
    });
});

describe(`verifyListingStatement`, () => {
    const statement = signListingStatement(consent, first);

    it(`holds a statement to the act, the platform and the account it is read for`, () => {
        expect(verifyListingStatement(statement, doc, { ...asPlatform, act: `withdraw` })).toMatchObject({ ok: false, reason: expect.stringMatching(/not a withdraw/u) });
        expect(verifyListingStatement(statement, doc, { ...asPlatform, platform: `https://api.other.example` })).toMatchObject({
            ok: false,
            reason: expect.stringMatching(/not this one/u),
        });
        expect(verifyListingStatement(statement, doc, { ...asPlatform, account: `someone@example.com` })).toMatchObject({
            ok: false,
            reason: expect.stringMatching(/not this account/u),
        });
    });

    it(`refuses one about another sandbox, by another key, or one the sandbox made before rotating`, () => {
        expect(verifyListingStatement(signListingStatement({ ...consent, sandbox: `ffffffffffff` }, first), doc, asPlatform)).toMatchObject({ ok: false });
        expect(verifyListingStatement(signListingStatement(consent, stranger), doc, asPlatform)).toMatchObject({
            ok: false,
            reason: expect.stringMatching(/current key/u),
        });
        expect(verifyListingStatement(statement, rotated, asPlatform)).toMatchObject({ ok: false, reason: expect.stringMatching(/current key/u) });
        expect(verifyListingStatement(signListingStatement(consent, second), rotated, asPlatform)).toEqual({ ok: true });
    });

    it(`refuses one lapsed, or dated ahead of the reader's clock`, () => {
        expect(verifyListingStatement(statement, doc, { ...asPlatform, now: NOW + 10 * MINUTE })).toMatchObject({ ok: false, reason: expect.stringMatching(/lapsed/u) });
        expect(verifyListingStatement(statement, doc, { ...asPlatform, now: NOW - 6 * MINUTE })).toMatchObject({ ok: false, reason: expect.stringMatching(/ahead/u) });
    });

    it(`refuses one whose words were changed after signing`, () => {
        expect(verifyListingStatement({ ...statement, account: `owner@example.com` }, doc, asPlatform)).toMatchObject({
            ok: false,
            reason: expect.stringMatching(/signature/u),
        });
    });
});
