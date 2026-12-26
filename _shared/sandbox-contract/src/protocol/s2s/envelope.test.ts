import { S2sEnvelopeIdSchema, type S2sEnvelope, S2sEnvelopeSchema, type S2sEnvelopeV2, type S2sPayload } from "../../schemas/s2s-wire.js";
import { canonicalBytes, fromBase64Url, toBase64Url } from "./canonical.js";
import { type EnvelopeAddressing, openEnvelope, openSealedBody, openSelfSigned, sealEnvelope, uuidv7, verifyEnvelope } from "./envelope.js";
import type { S2sKeySet } from "./keys.js";
import { keySetFor, keySetV1For, sealEnvelopeV1, seededRandom } from "./s2s.testing.js";
import { s2sSign } from "./sign.js";

const NOW = 1_800_000_000_000;
const alice = keySetFor(`alice`);
const bob = keySetFor(`bob`);
const bobBefore = keySetFor(`bob before`);
const mallory = keySetFor(`mallory`);

const addressing: EnvelopeAddressing = { from: `alice.sandbox.example`, to: `bob.example`, kind: `message`, thread: `t-1`, hops: 0, sentAt: NOW };
const payload: S2sPayload = { kind: `message`, subject: `hello`, text: `the plan is in the file`, attachments: [{ name: `plan.md`, data: `IyBQbGFu` }] };
const sealed = sealEnvelope({ addressing, payload, sender: alice, recipient: bob.public, random: seededRandom(`seal`) });

// Re-signed by the sender after a change, so only the encryption can refuse it.
const resigned = (envelope: S2sEnvelopeV2): S2sEnvelopeV2 => {
    const { sig: _sig, ...unsigned } = envelope;
    return { ...unsigned, sig: s2sSign(`envelope`, canonicalBytes(unsigned), alice) };
};

const flipByte = (text: string, at: number): string => {
    const bytes = fromBase64Url(text) ?? new Uint8Array();
    bytes[at] = (bytes[at] ?? 0) ^ 0x01;
    return toBase64Url(bytes);
};

describe("a UUIDv7", () => {
    it("starts with the time in milliseconds and carries version 7 and the RFC variant", () => {
        const id = uuidv7(NOW, seededRandom(`id`));
        expect(id.startsWith(`01a3185c-5000-7`)).toBe(true);
        expect(S2sEnvelopeIdSchema.safeParse(id).success).toBe(true);
        expect(uuidv7(NOW + 1, seededRandom(`id`)) > id).toBe(true);
    });
});

describe("an envelope", () => {
    it("fills the header from the addressing and the two key sets, leaving out what was not given", () => {
        expect(sealed).toMatchObject({ v: 2, from: `alice.sandbox.example`, fromFp: alice.fingerprint, to: `bob.example`, toFp: bob.fingerprint, kind: `message`, thread: `t-1`, hops: 0, sentAt: NOW });
        expect(Object.keys(sealed)).not.toContain(`replyTo`);
    });

    it("opens to the payload for the receiver after JSON and the schema, and again with the body key it answers alone", () => {
        const arrived = S2sEnvelopeSchema.parse(JSON.parse(JSON.stringify(sealed)));
        const opened = openEnvelope(arrived, { sender: alice.public, keys: [bob] });
        expect(opened).toEqual({ ok: true, header: expect.objectContaining({ id: sealed.id, kind: `message`, toFp: bob.fingerprint }), payload, key: expect.any(Uint8Array) });
        expect(opened.ok ? openSealedBody(arrived, opened.key) : undefined).toEqual(payload);
    });

    it("re-opens with its key only the envelope it came from, under its own header", () => {
        const opened = openEnvelope(sealed, { sender: alice.public, keys: [bob] });
        if (!opened.ok) {
            throw new Error(`it did not open`);
        }
        const other = sealEnvelope({ addressing, payload, sender: alice, recipient: bob.public });
        expect(openSealedBody(other, opened.key)).toBeUndefined();
        expect(openSealedBody({ ...sealed, thread: `t-2` }, opened.key)).toBeUndefined();
        expect(openSealedBody({ ...sealed, body: flipByte(sealed.body, 0) }, opened.key)).toBeUndefined();
        expect(openSealedBody(sealed, opened.key.slice(0, 16))).toBeUndefined();
        expect(openSealedBody({ ...sealed, kind: `report` }, opened.key)).toBeUndefined();
    });

    it("opens with a kept previous key set it was sealed to", () => {
        const late = sealEnvelope({ addressing, payload, sender: alice, recipient: bobBefore.public });
        expect(openEnvelope(late, { sender: alice.public, keys: [bob, bobBefore] })).toMatchObject({ ok: true, payload });
        expect(openEnvelope(late, { sender: alice.public, keys: [bob] })).toEqual({ ok: false, reason: `recipient` });
    });

    it("refuses another sender's keys, and another signer's signature", () => {
        expect(openEnvelope(sealed, { sender: mallory.public, keys: [bob] })).toEqual({ ok: false, reason: `signature` });
        const theirs = sealEnvelope({ addressing, payload, sender: mallory, recipient: bob.public });
        expect(verifyEnvelope({ ...sealed, sig: theirs.sig }, alice.public)).toBe(false);
        expect(verifyEnvelope(sealed, keySetV1For(`alice`).public)).toBe(false);
    });

    it("refuses any changed header field, as a signature that no longer verifies", () => {
        const changes: readonly Partial<S2sEnvelopeV2>[] = [
            { id: uuidv7(NOW) },
            { from: `mallory.example` },
            { to: `carol.example` },
            { kind: `report` },
            { thread: `t-2` },
            { as: `ada@acme.example` },
            { hops: 1 },
            { sentAt: NOW + 1 },
        ];
        for (const change of changes) {
            expect(openEnvelope({ ...sealed, ...change }, { sender: alice.public, keys: [bob] })).toEqual({ ok: false, reason: `signature` });
        }
    });

    it("refuses a changed byte of the body, the nonce or either half of the key agreement", () => {
        const { body, enc } = sealed;
        for (const changed of [
            { body: flipByte(body, 0) },
            { body: flipByte(body, (fromBase64Url(body)?.length ?? 1) - 1) },
            { enc: { ...enc, nonce: flipByte(enc.nonce, 11) } },
            { enc: { ...enc, hkem: flipByte(enc.hkem, 31) } },
            { enc: { ...enc, hkem: flipByte(enc.hkem, 32) } },
        ]) {
            expect(openEnvelope({ ...sealed, ...changed }, { sender: alice.public, keys: [bob] })).toEqual({ ok: false, reason: `signature` });
        }
    });

    it("binds the header to the body even under a fresh signature: the decryption itself refuses", () => {
        const { body, enc } = sealed;
        for (const changed of [
            { thread: `t-2` },
            { hops: 2 },
            { body: flipByte(body, 0) },
            { enc: { ...enc, nonce: flipByte(enc.nonce, 3) } },
            // Either half of the encapsulation: the ephemeral X25519 key, and the ML-KEM-1024 ciphertext.
            { enc: { ...enc, hkem: flipByte(enc.hkem, 3) } },
            { enc: { ...enc, hkem: flipByte(enc.hkem, 900) } },
            { enc: { ...enc, hkem: enc.hkem.slice(0, 100) } },
        ]) {
            expect(openEnvelope(resigned({ ...sealed, ...changed }), { sender: alice.public, keys: [bob] })).toEqual({ ok: false, reason: `decrypt` });
        }
    });

    it("does not open under another key set, even one the envelope is relabelled to", () => {
        expect(openEnvelope(resigned({ ...sealed, toFp: mallory.fingerprint }), { sender: alice.public, keys: [mallory] })).toEqual({ ok: false, reason: `decrypt` });
    });

    it("refuses a payload that is not its header's kind when sealing, and one that is no payload when opening", () => {
        expect(() => sealEnvelope({ addressing: { ...addressing, kind: `report` }, payload, sender: alice, recipient: bob.public })).toThrow(
            `s2s envelope: a message payload under a report header`,
        );
        const oversized = sealEnvelope({ addressing, payload: { ...payload, text: `x`.repeat(60_001) }, sender: alice, recipient: bob.public });
        expect(openEnvelope(oversized, { sender: alice.public, keys: [bob] })).toEqual({ ok: false, reason: `malformed` });
    });
});

describe("an s2s/1 envelope", () => {
    const aliceBefore = keySetV1For(`alice`);
    const bobV1 = keySetV1For(`bob`);
    const old = sealEnvelopeV1({ addressing: { ...addressing, id: uuidv7(NOW, seededRandom(`old id`)) }, payload, sender: aliceBefore, recipient: bobV1.public, random: seededRandom(`old`) });
    const arrived: S2sEnvelope = S2sEnvelopeSchema.parse(JSON.parse(JSON.stringify(old.envelope)));

    it("kept as it arrived, opens again with the body key its first opening answered, with no key set at all", () => {
        expect(openSealedBody(arrived, old.key)).toEqual(payload);
        expect(openSealedBody({ ...arrived, thread: `t-2` }, old.key)).toBeUndefined();
    });

    it("is never opened afresh: the sender is told it is the wrong version, even holding the key set it was sealed to", () => {
        expect(openEnvelope(arrived, { sender: aliceBefore.public, keys: [bob, bobV1] })).toEqual({ ok: false, reason: `version` });
        expect(openSelfSigned(arrived, [bob, bobV1], () => aliceBefore.public)).toEqual({ ok: false, reason: `version` });
    });

    it("still verifies under the s2s/1 keys that signed it, and under no s2s/2 key", () => {
        expect(verifyEnvelope(arrived, aliceBefore.public)).toBe(true);
        expect(verifyEnvelope(arrived, alice.public)).toBe(false);
    });
});

describe("a self-signed envelope (a stranger's request, its keys inside its body)", () => {
    // What the request's own payload says signed it: the keys of the sandbox the message names in its subject, standing in for
    // a request's embedded document.
    const signerNamed = (signing: S2sPayload): S2sKeySet["public"] | undefined => {
        if (signing.kind !== `message`) {
            return undefined;
        }
        return signing.subject === `alice` ? alice.public : signing.subject === `mallory` ? mallory.public : undefined;
    };
    const asAlice = sealEnvelope({ addressing, payload: { ...payload, subject: `alice` }, sender: alice, recipient: bob.public });

    it("opens when the keys its payload names signed it", () => {
        expect(openSelfSigned(asAlice, [bob], signerNamed)).toEqual({
            ok: true,
            header: expect.objectContaining({ id: asAlice.id }),
            payload: { ...payload, subject: `alice` },
            key: expect.any(Uint8Array),
        });
    });

    it("refuses as `signature` a body naming keys that did not sign it, or naming none", () => {
        const claimsMallory = sealEnvelope({ addressing, payload: { ...payload, subject: `mallory` }, sender: alice, recipient: bob.public });
        expect(openSelfSigned(claimsMallory, [bob], signerNamed)).toEqual({ ok: false, reason: `signature` });
        expect(openSelfSigned(sealed, [bob], signerNamed)).toEqual({ ok: false, reason: `signature` });
    });

    it("says `recipient` and `decrypt` before it ever reads a signer", () => {
        const never = (): S2sKeySet["public"] => {
            throw new Error(`read a signer for a body that does not open`);
        };
        expect(openSelfSigned(asAlice, [mallory], never)).toEqual({ ok: false, reason: `recipient` });
        expect(openSelfSigned({ ...asAlice, body: flipByte(asAlice.body, 0) }, [bob], never)).toEqual({ ok: false, reason: `decrypt` });
    });
});
