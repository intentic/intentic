import { hkemDecapsulate, hkemEncapsulate, hkemEncFromBytes, hkemEncToBytes, type HkemKeyPair, hkemPublicFromBytes } from "@intentic/sandbox-contract/crypto";
import { suiteKeysOf } from "@intentic/sandbox-contract/s2s";
import { keyIdOf } from "./author-id.js";
import { fromBase64Url } from "./bytes.js";
import { buildEnvelope, checkEnvelope, EnvelopeSchema } from "./envelope.js";
import { at, authorFor, keySetFor, signerFor, verify } from "./identity.testing.js";
import { targetRkey } from "./record-key.js";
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
const AUTHOR = keyIdOf(alice.public.hsig) ?? "";
// A recipient's side: its KEM and its public key, which finds its hinted slot.
const reader = (keySet: typeof bob) => ({ open: openKemFor(suiteKeysOf(keySet.secret).kem), publicKey: fromBase64Url(keySet.public.hkem) ?? new Uint8Array() });
const { log: aliceLog } = await authorFor(alice);
const { log: bobLog } = await authorFor(bob);
const { log: carolLog } = await authorFor(carol);
const toBobAndCarol = [...recipientsOf(bobLog.state), ...recipientsOf(carolLog.state)];

const note = { "@context": "https://schema.org", "@type": "Message", text: "the draft budget is attached" } as const;

describe("sealed records", () => {
    it("never seals a consensus-tier record, which the ledger must read", () => {
        const burn = { "@context": "https://schema.org", "@type": "BurnAction", additionalType: "intentic-ledger/1", amount: { value: 1 } } as const;
        expect(() => sealRecord({ record: burn, author: AUTHOR, key: "BurnAction/3l2a", recipients: toBobAndCarol, kem: sealKem })).toThrow("never sealed");
    });

    it("reaches an author through each device key in its key log, and opens for no one else", () => {
        const sealed = sealRecord({ record: note, author: AUTHOR, key: "Message/3l2a", recipients: toBobAndCarol, kem: sealKem });
        for (const recipient of [bob, carol]) {
            expect(openSealed({ sealed, author: AUTHOR, key: "Message/3l2a", ...reader(recipient) })).toEqual({ ok: true, value: note });
        }
        expect(openSealed({ sealed, author: AUTHOR, key: "Message/3l2a", ...reader(mallory) }).ok).toBe(false);
    });

    it("finds a hidden recipient's slot by trying, and says nothing of who it is for", () => {
        const sealed = sealRecord({ record: note, author: AUTHOR, key: "Sealed/3l2a", recipients: recipientsOf(bobLog.state, true), kem: sealKem });
        expect(sealed.recipients[0]).not.toHaveProperty("to");
        expect(openSealed({ sealed, author: AUTHOR, key: "Sealed/3l2a", open: reader(bob).open })).toEqual({ ok: true, value: note });
    });

    it("does not open when copied to another author's envelope or another key", () => {
        const sealed = sealRecord({ record: note, author: AUTHOR, key: "Message/3l2a", recipients: toBobAndCarol, kem: sealKem });
        expect(openSealed({ sealed, author: keyIdOf(mallory.public.hsig) ?? "", key: "Message/3l2a", ...reader(bob) }).ok).toBe(false);
        expect(openSealed({ sealed, author: AUTHOR, key: "Message/3l2b", ...reader(bob) }).ok).toBe(false);
    });

    it("holds the opened record to its key, so a public type cannot hide another", () => {
        const sealed = sealRecord({ record: note, author: AUTHOR, key: "Comment/3l2a", recipients: toBobAndCarol, kem: sealKem });
        expect(openSealed({ sealed, author: AUTHOR, key: "Comment/3l2a", ...reader(bob) })).toEqual({ ok: false, reason: "a Message cannot live at Comment/3l2a" });
    });

    it("keeps a sealed vote to one per question once opened", () => {
        const question = `inp://${AUTHOR}/Question/3l2a`;
        const vote = { "@context": "https://schema.org", "@type": "VoteAction", object: { "@id": question }, actionOption: "no" } as const;
        const key = `Sealed/${targetRkey(question)}`;
        const sealed = sealRecord({ record: vote, author: AUTHOR, key, recipients: toBobAndCarol, kem: sealKem });
        expect(openSealed({ sealed, author: AUTHOR, key, ...reader(bob) }).ok).toBe(true);
    });
});

describe("a sealed envelope", () => {
    it("rides the sealed lane, and verifies, hashes and is held without being opened", async () => {
        const sealed = sealRecord({ record: note, author: AUTHOR, key: "Sealed/3l2a", recipients: toBobAndCarol, kem: sealKem });
        const envelope = await buildEnvelope({ author: AUTHOR, signer: AUTHOR, n: 1, at: at(1), op: "put", key: "Sealed/3l2a", sealed }, signerFor(alice));
        expect(envelope.head.lane).toBe("sealed");
        const checked = checkEnvelope(envelope, aliceLog.state, verify);
        expect(checked.ok && checked.value.lane).toBe("sealed");
        expect(EnvelopeSchema.safeParse({ ...envelope, head: { ...envelope.head, lane: undefined } }).success).toBe(false);
        expect(EnvelopeSchema.safeParse({ ...envelope, record: note }).success).toBe(false);
        const opened = checked.ok && checked.value.envelope.sealed !== undefined ? openSealed({ sealed: checked.value.envelope.sealed, author: AUTHOR, key: "Sealed/3l2a", ...reader(carol) }) : undefined;
        expect(opened).toEqual({ ok: true, value: note });
    });
});
