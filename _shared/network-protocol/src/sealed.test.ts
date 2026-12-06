import { hkemDecapsulate, hkemEncapsulate, hkemEncFromBytes, hkemEncToBytes, type HkemKeyPair, hkemPublicFromBytes } from "@intentic/sandbox-contract/crypto";
import { suiteKeysOf } from "@intentic/sandbox-contract/s2s";
import { keyIdOf } from "./author-id.js";
import { fromBase64Url } from "./bytes.js";
import { buildEnvelope, checkEnvelope, checkServed, EnvelopeSchema, huskOf } from "./envelope.js";
import { stateOf, versionOf } from "./envelope-state.js";
import { checked } from "./envelope.testing.js";
import { at, authorFor, keySetFor, signerFor, verify } from "./identity.testing.js";
import { targetRkey } from "./record-key.js";
import { keyOf } from "./records.js";
import { type OpenKem, openSealed, recipientsOf, type SealKem, sealRecord } from "./sealed.js";

// The host's side, as a sandbox wires it: hkem/1 from the contract, over the bytes this package passes. The protocol never
// sees a curve or a private key; these two functions are all it is handed.
const sealKem: SealKem = (publicKey, context, info) => {
    const to = hkemPublicFromBytes(publicKey);
    if (to === undefined) {
        throw new TypeError("not an hkem/1 public key");
    }
    const { enc, key } = hkemEncapsulate(to, context, info);
    return { enc: hkemEncToBytes(enc), key };
};
const openKemFor =
    (keys: HkemKeyPair): OpenKem =>
    (enc, context, info) => {
        const parsed = hkemEncFromBytes(enc);
        return parsed === undefined ? undefined : hkemDecapsulate(parsed, keys, context, info);
    };

const alice = keySetFor("alice");
const bob = keySetFor("bob");
const carol = keySetFor("carol");
const mallory = keySetFor("mallory");
// A recipient's side: its KEM and its public key, which finds its hinted slot.
const reader = (keySet: typeof bob) => ({ open: openKemFor(suiteKeysOf(keySet.secret).kem), publicKey: fromBase64Url(keySet.public.hkem) ?? new Uint8Array() });
const { log: aliceLog } = await authorFor(alice);
const { log: bobLog } = await authorFor(bob);
const { log: carolLog } = await authorFor(carol);
const { log: malloryLog } = await authorFor(mallory);
const AUTHOR = aliceLog.state.author;
const SIGNER = keyIdOf(alice.public.hsig) ?? "";
const toBobAndCarol = [...recipientsOf(bobLog.state), ...recipientsOf(carolLog.state)];

const note = { "@context": "https://schema.org", "@type": "Message", identifier: "3l2a", text: "the draft budget is attached" } as const;

describe("sealed records", () => {
    it("never seals a consensus-tier record, which the ledger must read", () => {
        const burn = { "@context": "https://schema.org", "@type": "BurnAction", additionalType: "intentic-ledger/1", amount: { value: 1 } } as const;
        expect(() => sealRecord({ record: burn, author: AUTHOR, recipients: toBobAndCarol, kem: sealKem })).toThrow("never sealed");
    });

    it("reaches an author through each device key in its key log, and opens for no one else", () => {
        const sealed = sealRecord({ record: note, author: AUTHOR, recipients: toBobAndCarol, kem: sealKem });
        for (const recipient of [bob, carol]) {
            expect(openSealed({ sealed, author: AUTHOR, ...reader(recipient) })).toEqual({ ok: true, value: note });
        }
        expect(openSealed({ sealed, author: AUTHOR, ...reader(mallory) }).ok).toBe(false);
    });

    it("finds a hidden recipient's slot by trying, and says nothing of who it is for", () => {
        const sealed = sealRecord({ record: note, author: AUTHOR, recipients: recipientsOf(bobLog.state, true), kem: sealKem });
        expect(sealed.recipients[0]).not.toHaveProperty("to");
        expect(openSealed({ sealed, author: AUTHOR, open: reader(bob).open })).toEqual({ ok: true, value: note });
    });

    it("is bound to its author: copied into another author's envelope, it does not open", () => {
        const sealed = sealRecord({ record: note, author: AUTHOR, recipients: toBobAndCarol, kem: sealKem });
        expect(openSealed({ sealed, author: malloryLog.state.author, ...reader(bob) })).toEqual({ ok: false, reason: "the record is not sealed to this key, or was changed" });
        expect(openSealed({ sealed, author: AUTHOR, ...reader(bob) }).ok).toBe(true);
    });

    it("hides what it is from a holder, and gives its recipient the key its data derives: a sealed vote is one vote", () => {
        const question = `inp://${AUTHOR}/Question/3l2a`;
        const vote = { "@context": "https://schema.org", "@type": "VoteAction", object: { "@id": question }, actionOption: "no" } as const;
        const opened = openSealed({ sealed: sealRecord({ record: vote, author: AUTHOR, recipients: toBobAndCarol, kem: sealKem }), author: AUTHOR, ...reader(bob) });
        expect(opened.ok && keyOf(opened.value)).toBe(`VoteAction/${targetRkey(question)}`);
        const keyless = { "@context": "https://schema.org", "@type": "SocialMediaPosting", text: "no identifier" } as const;
        const refused = openSealed({ sealed: sealRecord({ record: keyless, author: AUTHOR, recipients: toBobAndCarol, kem: sealKem }), author: AUTHOR, ...reader(bob) });
        expect(refused).toEqual({ ok: false, reason: "the SocialMediaPosting carries no identifier, which is the rkey of its key" });
    });
});

describe("a sealed envelope", () => {
    const seal = (record: Parameters<typeof sealRecord>[0]["record"], n: number, second: number) =>
        buildEnvelope({ author: AUTHOR, signer: SIGNER, n, at: at(second), sealed: sealRecord({ record, author: AUTHOR, recipients: toBobAndCarol, kem: sealKem }) }, signerFor(alice));

    it("rides the sealed lane, and verifies, hashes and is held without being opened", async () => {
        const envelope = await seal(note, 1, 1);
        expect(envelope.head).toMatchObject({ v: 4, lane: "sealed", n: 1 });
        const result = checkEnvelope(envelope, aliceLog.state, verify);
        expect(result.ok && result.value.lane).toBe("sealed");
        expect(EnvelopeSchema.safeParse({ ...envelope, head: { ...envelope.head, lane: undefined } }).success).toBe(false);
        expect(EnvelopeSchema.safeParse({ ...envelope, record: note }).success).toBe(false);
        const opened = envelope.sealed === undefined ? undefined : openSealed({ sealed: envelope.sealed, author: AUTHOR, ...reader(carol) });
        expect(opened).toEqual({ ok: true, value: note });
        const husk = checkServed(huskOf(envelope), aliceLog.state, verify);
        expect(husk.ok && [husk.value.kind, husk.value.lane]).toEqual(["husk", "sealed"]);
    });

    it("is taken down by a sealed DeleteAction, which only its recipients read and apply", async () => {
        const sent = checked(await seal(note, 1, 1), aliceLog.state);
        const deletion = { "@context": "https://schema.org", "@type": "DeleteAction", object: { "@id": `inp://${AUTHOR}/Message/3l2a` } } as const;
        const taken = checked(await seal(deletion, 2, 2), aliceLog.state);
        // A holder reads neither, so it places neither and drops nothing; a recipient opens both and the message is gone.
        const held = stateOf([versionOf(sent), versionOf(taken)]);
        expect([held.live.size, held.deleted.size]).toEqual([0, 0]);
        const open = (each: typeof sent) => (each.envelope.sealed === undefined ? undefined : openSealed({ sealed: each.envelope.sealed, author: AUTHOR, ...reader(bob) }));
        const [message, removal] = [open(sent), open(taken)];
        expect(message?.ok && removal?.ok).toBe(true);
        const before = stateOf([versionOf(sent, message?.ok ? message.value : undefined)]);
        expect([...before.live.keys()]).toEqual([`inp://${AUTHOR}/Message/3l2a`]);
        const after = stateOf([versionOf(sent, message?.ok ? message.value : undefined), versionOf(taken, removal?.ok ? removal.value : undefined)]);
        expect(after.live.size).toBe(0);
        expect(after.deleted).toEqual(new Map([[sent.id, taken.id]]));
    });

    it("is dropped by holders when a public DeleteAction names its envelope, though they never read it", async () => {
        const sent = checked(await seal(note, 4, 4), aliceLog.state);
        const deletion = { "@context": "https://schema.org", "@type": "DeleteAction", object: { "@id": `inp://${AUTHOR}/${sent.id}` } } as const;
        const taken = checked(await buildEnvelope({ author: AUTHOR, signer: SIGNER, n: 1, at: at(5), record: deletion }, signerFor(alice)), aliceLog.state);
        expect(stateOf([versionOf(sent), versionOf(taken)]).deleted).toEqual(new Map([[sent.id, taken.id]]));
    });

    it("refuses a sealed DeleteAction that names another author's content, once opened", async () => {
        const deletion = { "@context": "https://schema.org", "@type": "DeleteAction", object: { "@id": `inp://${bobLog.state.author}/Message/3l2a` } } as const;
        const envelope = await seal(deletion, 3, 3);
        expect(checkEnvelope(envelope, aliceLog.state, verify).ok).toBe(true);
        const opened = envelope.sealed === undefined ? undefined : openSealed({ sealed: envelope.sealed, author: AUTHOR, ...reader(bob) });
        expect(opened).toEqual({ ok: false, reason: `it deletes content of ${bobLog.state.author}, and an author deletes only its own` });
    });
});
