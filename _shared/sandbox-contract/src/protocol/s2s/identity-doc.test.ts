import { type S2sIdentityPrevV2, SandboxIdentitySchema, type SandboxIdentityV2 } from "../../schemas/s2s-identity.js";
import { canonicalBytes, fromBase64Url, toBase64Url } from "./canonical.js";
import {
    classifyIdentityChange,
    type IdentityFacts,
    type PinnedIdentity,
    protocolProblem,
    signIdentity,
    speaksS2s,
    verifyIdentity,
    vouchFor,
} from "./identity-doc.js";
import { keySetFor, keySetV1For, recoveryKeyFor, recoveryKeyV1For, signIdentityV1 } from "./s2s.testing.js";
import { s2sSign } from "./sign.js";

const NOW = 1_800_000_000_000;
const HOST = `0123456789ab.sandbox.example`;
const DOMAIN = `ops.acme.example`;
const first = keySetFor(`first`);
const second = keySetFor(`second`);
const stranger = keySetFor(`stranger`);
// The suite's one hsig-root/1 recovery key, which signs once below (byRecovery): SLH-DSA takes seconds to sign.
const recovery = recoveryKeyFor(`ops`);
const facts: IdentityFacts = { sandbox: `0123456789ab`, name: `ops`, host: HOST, domains: [DOMAIN], recovery: recovery.fingerprint, issuedAt: NOW };

const byFirst = vouchFor(facts.sandbox, second, { by: `key`, keySet: first }, NOW + 1);
const byRecovery = vouchFor(facts.sandbox, second, { by: `recovery`, recovery }, NOW + 2);
const original = signIdentity(facts, first);
const rotated = signIdentity({ ...facts, issuedAt: NOW + 1 }, second, byFirst);
const recovered = signIdentity({ ...facts, issuedAt: NOW + 2 }, second, byRecovery);
const rekeyed = signIdentity({ ...facts, issuedAt: NOW + 3 }, second);

const pinned: PinnedIdentity = { address: HOST, fingerprint: first.fingerprint, recovery: recovery.fingerprint };

// One variant of a vouch, narrowed so a test can change one of its fields and keep the rest of its shape.
const keyPrevV2Of = (prev: S2sIdentityPrevV2) => {
    if (prev.by === `key` && `hsig` in prev.keys && `hsig` in prev.sig) {
        return { ...prev, keys: prev.keys, sig: prev.sig };
    }
    throw new Error(`not an s2s/2 key vouch`);
};
const keyPrevV1Of = (prev: S2sIdentityPrevV2) => {
    if (prev.by === `key` && `mlkem768` in prev.keys && `mldsa65` in prev.sig) {
        return { ...prev, keys: prev.keys, sig: prev.sig };
    }
    throw new Error(`not an s2s/1 key vouch`);
};
const rootPrevOf = (prev: S2sIdentityPrevV2) => {
    if (prev.by === `recovery` && `hsigRoot` in prev.keys && `hsigRoot` in prev.sig) {
        return { ...prev, keys: prev.keys, sig: prev.sig };
    }
    throw new Error(`not an s2s/2 recovery vouch`);
};

const flipByte = (text: string, at: number): string => {
    const bytes = fromBase64Url(text) ?? new Uint8Array();
    bytes[at] = (bytes[at] ?? 0) ^ 0x01;
    return toBase64Url(bytes);
};

describe("an identity document", () => {
    it("carries the facts, the key set's public keys and fingerprint, and s2s/2, and verifies", () => {
        expect(original).toMatchObject({
            v: 2,
            sandbox: `0123456789ab`,
            name: `ops`,
            host: HOST,
            domains: [DOMAIN],
            keys: first.public,
            fingerprint: first.fingerprint,
            recovery: recovery.fingerprint,
            protocols: [`s2s/2`],
            issuedAt: NOW,
        });
        expect(Object.keys(original)).not.toContain(`prev`);
        expect(fromBase64Url(original.sig.hsig)?.length).toBe(64 + 4627);
        expect(verifyIdentity(original)).toEqual({ ok: true });
        expect(speaksS2s(original)).toBe(true);
        expect(protocolProblem(original)).toBeUndefined();
    });

    it("lists its domains once each, sorted", () => {
        expect(signIdentity({ ...facts, domains: [`b.example`, `a.example`, `b.example`] }, first).domains).toEqual([`a.example`, `b.example`]);
    });

    it("survives JSON and the schema whole, so what arrives over the wire still verifies", () => {
        const arrived = SandboxIdentitySchema.parse(JSON.parse(JSON.stringify(rotated)));
        expect(arrived).toEqual(rotated);
        expect(verifyIdentity(arrived)).toEqual({ ok: true });
    });

    it("keeps a field this build does not know, which a later build signed, and fails without it", () => {
        const { sig: _sig, ...unsigned } = original;
        const later = { ...unsigned, motto: `hello` };
        const signed = { ...later, sig: s2sSign(`identity`, canonicalBytes(later), first) };
        const arrived = SandboxIdentitySchema.parse(JSON.parse(JSON.stringify(signed)));
        expect(verifyIdentity(arrived)).toEqual({ ok: true });
        const { motto: _motto, ...stripped } = arrived;
        expect(verifyIdentity(stripped)).toEqual({ ok: false, reason: `its signature does not verify` });
    });

    it("fails when any fact is changed after signing", () => {
        const changes: readonly Partial<SandboxIdentityV2>[] = [
            { name: `opz` },
            { host: `evil.example` },
            { domains: [] },
            { domains: [DOMAIN, `bank.example`] },
            { issuedAt: NOW + 1 },
            { protocols: [`s2s/1`, `s2s/2`] },
            { recovery: recoveryKeyV1For(`other`).fingerprint },
        ];
        for (const change of changes) {
            expect(verifyIdentity({ ...original, ...change })).toEqual({ ok: false, reason: `its signature does not verify` });
        }
    });

    it("fails when its keys are not the ones its fingerprint is over", () => {
        expect(verifyIdentity({ ...original, keys: { ...original.keys, hkem: stranger.public.hkem } })).toEqual({
            ok: false,
            reason: `its fingerprint is not over its keys`,
        });
        expect(verifyIdentity({ ...original, fingerprint: stranger.fingerprint })).toEqual({ ok: false, reason: `its fingerprint is not over its keys` });
    });

    it("fails when its signature is another's, or changed in either half", () => {
        const theirs = signIdentity(facts, stranger);
        expect(verifyIdentity({ ...original, sig: theirs.sig })).toEqual({ ok: false, reason: `its signature does not verify` });
        expect(verifyIdentity({ ...original, sig: { hsig: flipByte(original.sig.hsig, 10) } })).toEqual({ ok: false, reason: `its signature does not verify` });
        expect(verifyIdentity({ ...original, sig: { hsig: flipByte(original.sig.hsig, 3000) } })).toEqual({ ok: false, reason: `its signature does not verify` });
    });
});

describe("a document's prev", () => {
    it("names the previous key set and verifies with it", () => {
        expect(rotated.prev).toMatchObject({ by: `key`, fingerprint: first.fingerprint, keys: first.public, at: NOW + 1 });
        expect(verifyIdentity(rotated)).toEqual({ ok: true });
    });

    it("names the recovery key and verifies with it, its hsig-root/1 signature 29856 bytes", () => {
        expect(recovered.prev).toMatchObject({ by: `recovery`, fingerprint: recovery.fingerprint, keys: recovery.public, at: NOW + 2 });
        expect(recovered.prev !== undefined && `hsigRoot` in recovered.prev.sig ? fromBase64Url(recovered.prev.sig.hsigRoot)?.length : undefined).toBe(64 + 29_792);
        expect(verifyIdentity(recovered)).toEqual({ ok: true });
        expect(verifyIdentity(SandboxIdentitySchema.parse(JSON.parse(JSON.stringify(recovered))))).toEqual({ ok: true });
    });

    it("fails for a recovery vouch changed in its signature or claiming another recovery key", () => {
        const root = rootPrevOf(byRecovery);
        const flipped = { ...root, sig: { hsigRoot: flipByte(root.sig.hsigRoot, 5000) } };
        expect(verifyIdentity(signIdentity(facts, second, flipped))).toEqual({ ok: false, reason: `its prev signature does not verify` });
        const other = recoveryKeyFor(`other`);
        expect(verifyIdentity(signIdentity(facts, second, { ...root, keys: other.public }))).toEqual({
            ok: false,
            reason: `its prev keys are not the ones prev's fingerprint names`,
        });
    });

    it("still verifies when the document is signed again with other facts, the voucher long gone", () => {
        const later = signIdentity({ ...facts, name: `ops 2`, domains: [`other.example`], issuedAt: NOW + 50 }, second, byRecovery);
        expect(verifyIdentity(later)).toEqual({ ok: true });
    });

    it("fails under another successor or for another sandbox", () => {
        expect(verifyIdentity(signIdentity(facts, stranger, byFirst))).toEqual({ ok: false, reason: `its prev signature does not verify` });
        expect(verifyIdentity(signIdentity({ ...facts, sandbox: `fedcba987654` }, second, byFirst))).toEqual({ ok: false, reason: `its prev signature does not verify` });
    });

    it("fails when it claims a key it was not signed by, or a changed time", () => {
        const byStranger = keyPrevV2Of(vouchFor(facts.sandbox, second, { by: `key`, keySet: stranger }, NOW + 1));
        const claimed = { ...byStranger, fingerprint: first.fingerprint, keys: first.public };
        expect(verifyIdentity(signIdentity(facts, second, claimed))).toEqual({ ok: false, reason: `its prev signature does not verify` });
        expect(verifyIdentity(signIdentity(facts, second, { ...keyPrevV2Of(byFirst), at: NOW + 9 }))).toEqual({ ok: false, reason: `its prev signature does not verify` });
    });

    it("fails when its keys are not the ones its fingerprint names", () => {
        expect(verifyIdentity(signIdentity(facts, second, { ...keyPrevV2Of(byFirst), keys: stranger.public }))).toEqual({
            ok: false,
            reason: `its prev keys are not the ones prev's fingerprint names`,
        });
    });
});

describe("the rotation table", () => {
    it("is unchanged for the pinned key at the pinned address", () => {
        expect(classifyIdentityChange({ pinned, next: original, address: HOST })).toEqual({ kind: `unchanged` });
    });

    it("is rotated for a new key whose prev the pinned key signed", () => {
        expect(classifyIdentityChange({ pinned, next: rotated, address: HOST })).toEqual({ kind: `rotated` });
    });

    it("is recovered for a new key whose prev the pinned recovery key signed, and key-changed when none was pinned", () => {
        expect(classifyIdentityChange({ pinned, next: recovered, address: HOST })).toEqual({ kind: `recovered` });
        expect(classifyIdentityChange({ pinned: { address: HOST, fingerprint: first.fingerprint }, next: recovered, address: HOST })).toEqual({ kind: `key-changed` });
    });

    it("is rekeyed-by-domain for a domain contact whose TXT record names the new key and host", () => {
        const byDomain: PinnedIdentity = { ...pinned, address: DOMAIN };
        expect(classifyIdentityChange({ pinned: byDomain, next: rekeyed, address: DOMAIN, txt: { fingerprint: second.fingerprint, host: HOST } })).toEqual({
            kind: `rekeyed-by-domain`,
        });
    });

    it("is key-changed when the record names the old key or another host, when there is none, or when the contact is a host", () => {
        const byDomain: PinnedIdentity = { ...pinned, address: DOMAIN };
        expect(classifyIdentityChange({ pinned: byDomain, next: rekeyed, address: DOMAIN, txt: { fingerprint: first.fingerprint, host: HOST } })).toEqual({ kind: `key-changed` });
        expect(classifyIdentityChange({ pinned: byDomain, next: rekeyed, address: DOMAIN, txt: { fingerprint: second.fingerprint, host: `other.example` } })).toEqual({
            kind: `key-changed`,
        });
        expect(classifyIdentityChange({ pinned: byDomain, next: rekeyed, address: DOMAIN })).toEqual({ kind: `key-changed` });
        expect(classifyIdentityChange({ pinned, next: rekeyed, address: HOST, txt: { fingerprint: second.fingerprint, host: HOST } })).toEqual({ kind: `key-changed` });
    });

    it("is key-changed for a new key whose prev a key nobody pinned signed", () => {
        const elsewhere = signIdentity({ ...facts, issuedAt: NOW + 4 }, second, vouchFor(facts.sandbox, second, { by: `key`, keySet: stranger }, NOW + 4));
        expect(classifyIdentityChange({ pinned, next: elsewhere, address: HOST })).toEqual({ kind: `key-changed` });
    });

    it("is moved for a new address the pinned key, or a prev it or the recovery key signed, proves", () => {
        const at = `fedcba987654.sandbox.example`;
        expect(classifyIdentityChange({ pinned, next: signIdentity({ ...facts, host: at }, first), address: at })).toEqual({ kind: `moved`, via: `same-key` });
        expect(classifyIdentityChange({ pinned, next: signIdentity({ ...facts, host: at }, second, byFirst), address: at })).toEqual({
            kind: `moved`,
            via: `rotated`,
        });
        expect(classifyIdentityChange({ pinned, next: signIdentity({ ...facts, host: at }, second, byRecovery), address: at })).toEqual({
            kind: `moved`,
            via: `recovered`,
        });
    });

    it("is unrelated for a new address with no proof: a new contact, not this one", () => {
        expect(classifyIdentityChange({ pinned, next: signIdentity({ ...facts, host: `x.example` }, stranger), address: `x.example` })).toEqual({ kind: `unrelated` });
    });

    it("is invalid for a document that does not verify, whatever else it claims", () => {
        expect(classifyIdentityChange({ pinned, next: { ...rotated, name: `changed` }, address: HOST })).toEqual({ kind: `invalid`, reason: `its signature does not verify` });
    });
});

describe("an s2s/1 document, still read", () => {
    const oldFirst = keySetV1For(`first`);
    const oldSecond = keySetV1For(`second`);
    const oldRecovery = recoveryKeyV1For(`ops`);
    const oldFacts: IdentityFacts = { ...facts, recovery: oldRecovery.fingerprint };
    const old = signIdentityV1(oldFacts, oldFirst);
    const oldRotated = signIdentityV1({ ...oldFacts, issuedAt: NOW + 1 }, oldSecond, { keySet: oldFirst, at: NOW + 1 });

    it("parses as v1 and verifies, with the s2s/1 vouch a rotation under s2s/1 carried", () => {
        const arrived = SandboxIdentitySchema.parse(JSON.parse(JSON.stringify(oldRotated)));
        expect(arrived.v).toBe(1);
        expect(verifyIdentity(old)).toEqual({ ok: true });
        expect(verifyIdentity(arrived)).toEqual({ ok: true });
        expect(verifyIdentity({ ...old, name: `changed` })).toEqual({ ok: false, reason: `its signature does not verify` });
    });

    it("is one this sandbox no longer talks to, and says the other sandbox needs an update", () => {
        expect(speaksS2s(old)).toBe(false);
        expect(protocolProblem(old)).toBe(`${HOST} speaks only s2s/1, which this sandbox no longer sends under: that sandbox needs an update before the two can talk`);
        expect(protocolProblem({ ...old, protocols: [`s2s/9`] })).toBe(`${HOST} does not speak s2s/2`);
        // A document of the old shape claiming the new protocol is still not one: the shape is what is checked.
        expect(speaksS2s({ ...old, protocols: [`s2s/2`] })).toBe(false);
    });

    it("hands its sandbox onto s2s/2: its key vouches, as s2s/1 signs, for the s2s/2 key that follows it", () => {
        const upgrade = vouchFor(facts.sandbox, first, { by: `key`, keySet: oldFirst }, NOW + 5);
        expect(upgrade).toMatchObject({ by: `key`, fingerprint: oldFirst.fingerprint, keys: oldFirst.public, at: NOW + 5 });
        expect(Object.keys(upgrade.sig).toSorted()).toEqual([`ed25519`, `mldsa65`]);
        const upgraded = signIdentity({ ...oldFacts, issuedAt: NOW + 5 }, first, upgrade);
        expect(upgraded.v).toBe(2);
        expect(verifyIdentity(SandboxIdentitySchema.parse(JSON.parse(JSON.stringify(upgraded))))).toEqual({ ok: true });
        // A contact that pinned the s2s/1 key follows it, its recovery key pinned too.
        const pinnedOld: PinnedIdentity = { address: HOST, fingerprint: oldFirst.fingerprint, recovery: oldRecovery.fingerprint };
        expect(classifyIdentityChange({ pinned: pinnedOld, next: upgraded, address: HOST })).toEqual({ kind: `rotated` });
        expect(classifyIdentityChange({ pinned: { ...pinnedOld, fingerprint: oldSecond.fingerprint }, next: upgraded, address: HOST })).toEqual({ kind: `key-changed` });
    });

    it("refuses an upgrade vouch for another successor, changed, or claiming another s2s/1 key", () => {
        const upgrade = keyPrevV1Of(vouchFor(facts.sandbox, first, { by: `key`, keySet: oldFirst }, NOW + 5));
        expect(verifyIdentity(signIdentity(oldFacts, second, upgrade))).toEqual({ ok: false, reason: `its prev signature does not verify` });
        expect(verifyIdentity(signIdentity(oldFacts, first, { ...upgrade, at: NOW + 6 }))).toEqual({ ok: false, reason: `its prev signature does not verify` });
        expect(verifyIdentity(signIdentity(oldFacts, first, { ...upgrade, keys: oldSecond.public }))).toEqual({
            ok: false,
            reason: `its prev keys are not the ones prev's fingerprint names`,
        });
    });

    it("recovers with its isrs1 recovery key onto a new s2s/2 key, which a contact pinning that isr1 key accepts", () => {
        const vouch = vouchFor(facts.sandbox, second, { by: `recovery`, recovery: oldRecovery }, NOW + 7);
        expect(vouch).toMatchObject({ by: `recovery`, fingerprint: oldRecovery.fingerprint, keys: oldRecovery.public });
        const back = signIdentity({ ...oldFacts, issuedAt: NOW + 7 }, second, vouch);
        expect(verifyIdentity(SandboxIdentitySchema.parse(JSON.parse(JSON.stringify(back))))).toEqual({ ok: true });
        expect(back.recovery?.startsWith(`isr1:`)).toBe(true);
        const pinnedOld: PinnedIdentity = { address: HOST, fingerprint: oldFirst.fingerprint, recovery: oldRecovery.fingerprint };
        expect(classifyIdentityChange({ pinned: pinnedOld, next: back, address: HOST })).toEqual({ kind: `recovered` });
        expect(classifyIdentityChange({ pinned: { ...pinnedOld, recovery: recovery.fingerprint }, next: back, address: HOST })).toEqual({ kind: `key-changed` });
    });
});

describe("a document of either version", () => {
    it("is told apart by its v, and neither verifies with the other's fields swapped in", () => {
        const old = signIdentityV1(facts, keySetV1For(`first`));
        expect(SandboxIdentitySchema.safeParse({ ...JSON.parse(JSON.stringify(original)), keys: old.keys, fingerprint: old.fingerprint }).success).toBe(false);
        expect(SandboxIdentitySchema.safeParse({ ...JSON.parse(JSON.stringify(original)), v: 1 }).success).toBe(false);
        expect(SandboxIdentitySchema.safeParse({ ...JSON.parse(JSON.stringify(old)), v: 2 }).success).toBe(false);
    });
});
