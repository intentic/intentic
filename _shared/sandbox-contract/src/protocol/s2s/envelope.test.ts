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
    it("fills the header from the addressing and the two key sets, as s2s/2", () => {
        expect(sealed).toMatchObject({ v: 2, from: `alice.sandbox.example`, fromFp: alice.fingerprint, to: `bob.example`, toFp: bob.fingerprint, kind: `message`, thread: `t-1`, hops: 0, sentAt: NOW });
        expect(sealed.fromFp.startsWith(`isk2:`)).toBe(true);
        expect(S2sEnvelopeIdSchema.safeParse(sealed.id).success).toBe(true);
        expect(Object.keys(sealed)).not.toContain(`replyTo`);
        expect(Object.keys(sealed.enc).toSorted()).toEqual([`hkem`, `nonce`]);
        expect(fromBase64Url(sealed.enc.nonce)?.length).toBe(12);
        expect(fromBase64Url(sealed.enc.hkem)?.length).toBe(32 + 1568);
        expect(fromBase64Url(sealed.sig.hsig)?.length).toBe(64 + 4627);
    });

    it("opens to the payload for the receiver, after JSON and the schema", () => {
        const arrived = S2sEnvelopeSchema.parse(JSON.parse(JSON.stringify(sealed)));
        const opened = openEnvelope(arrived, { sender: alice.public, keys: [bob] });
        expect(opened).toEqual({ ok: true, header: expect.objectContaining({ id: sealed.id, kind: `message`, toFp: bob.fingerprint }), payload, key: expect.any(Uint8Array) });
    });

    it("answers the body key, which opens the envelope again as it arrived with no key set at all", () => {
        const opened = openEnvelope(sealed, { sender: alice.public, keys: [bob] });
        if (!opened.ok) {
            throw new Error(`it did not open`);
        }
        expect(opened.key.length).toBe(32);
        const kept = S2sEnvelopeSchema.parse(JSON.parse(JSON.stringify(sealed)));
        expect(openSealedBody(kept, opened.key)).toEqual(payload);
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

    it("hides the payload: no word of it is in the envelope", () => {
        const text = JSON.stringify(sealed);
        expect(text.includes(`the plan is in the file`)).toBe(false);
        expect(text.includes(`plan.md`)).toBe(false);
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

    it("refuses every changed byte of the body, and changed bytes of the key agreement", () => {
        const bodyBytes = fromBase64Url(sealed.body)?.length ?? 0;
        expect(bodyBytes).toBeGreaterThan(16);
        for (let at = 0; at < bodyBytes; at++) {
            expect(openEnvelope({ ...sealed, body: flipByte(sealed.body, at) }, { sender: alice.public, keys: [bob] })).toEqual({ ok: false, reason: `signature` });
        }
        for (const at of [0, 11]) {
            expect(verifyEnvelope({ ...sealed, enc: { ...sealed.enc, nonce: flipByte(sealed.enc.nonce, at) } }, alice.public)).toBe(false);
        }
        for (const at of [0, 31, 32, 800, 1599]) {
            expect(verifyEnvelope({ ...sealed, enc: { ...sealed.enc, hkem: flipByte(sealed.enc.hkem, at) } }, alice.public)).toBe(false);
        }
    });

    it("binds the header to the body even under a fresh signature: the decryption itself refuses", () => {
        const options = { sender: alice.public, keys: [bob] };
        expect(openEnvelope(resigned({ ...sealed, thread: `t-2` }), options)).toEqual({ ok: false, reason: `decrypt` });
        expect(openEnvelope(resigned({ ...sealed, hops: 2 }), options)).toEqual({ ok: false, reason: `decrypt` });
        expect(openEnvelope(resigned({ ...sealed, body: flipByte(sealed.body, 0) }), options)).toEqual({ ok: false, reason: `decrypt` });
        expect(openEnvelope(resigned({ ...sealed, enc: { ...sealed.enc, nonce: flipByte(sealed.enc.nonce, 3) } }), options)).toEqual({ ok: false, reason: `decrypt` });
        // Either half of the encapsulation: the ephemeral X25519 key, and the ML-KEM-1024 ciphertext.
        expect(openEnvelope(resigned({ ...sealed, enc: { ...sealed.enc, hkem: flipByte(sealed.enc.hkem, 3) } }), options)).toEqual({ ok: false, reason: `decrypt` });
        expect(openEnvelope(resigned({ ...sealed, enc: { ...sealed.enc, hkem: flipByte(sealed.enc.hkem, 900) } }), options)).toEqual({ ok: false, reason: `decrypt` });
        expect(openEnvelope(resigned({ ...sealed, enc: { ...sealed.enc, hkem: sealed.enc.hkem.slice(0, 100) } }), options)).toEqual({ ok: false, reason: `decrypt` });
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

    it("carries a kind this build does not know in its header, for the door to refuse by name", () => {
        expect(S2sEnvelopeSchema.safeParse({ ...sealed, kind: `poll.vote` }).success).toBe(true);
    });
});

describe("an s2s/1 envelope", () => {
    const aliceBefore = keySetV1For(`alice`);
    const bobV1 = keySetV1For(`bob`);
    const old = sealEnvelopeV1({ addressing: { ...addressing, id: uuidv7(NOW, seededRandom(`old id`)) }, payload, sender: aliceBefore, recipient: bobV1.public, random: seededRandom(`old`) });
    const arrived: S2sEnvelope = S2sEnvelopeSchema.parse(JSON.parse(JSON.stringify(old.envelope)));

    it("still parses, as v1, beside s2s/2's", () => {
        expect(arrived.v).toBe(1);
        expect(S2sEnvelopeSchema.parse(JSON.parse(JSON.stringify(sealed))).v).toBe(2);
    });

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
