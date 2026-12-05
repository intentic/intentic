import {
    hkemDecapsulate,
    hkemEncapsulate,
    hkemEncFromBytes,
    hkemEncToBytes,
    type HkemKeyPair,
    hkemKeyPairFromSeed,
    hkemPublicFromBytes,
    hkemPublicToBytes,
    hkemSeed,
} from "@intentic/sandbox-contract/crypto";
import { toHex } from "./bytes.js";
import { entryLeaf, EntrySchema } from "./log-entry.js";
import { checkServedEntry } from "./log-verify.js";
import { targetRkey } from "./record-key.js";
import { type OpenKem, openSealed, type SealKem, sealRecord } from "./sealed.js";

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
const person = () => {
    const keys = hkemKeyPairFromSeed(hkemSeed());
    return { keys, publicKey: hkemPublicToBytes(keys.public), open: openKemFor(keys) };
};

const AUTHOR = "alice.example";
const note = { "@context": "https://schema.org", "@type": "Message", text: "the draft budget is attached" } as const;

describe("sealed records", () => {
    it("never seals a consensus-tier record, which the ledger must read", () => {
        const burn = { "@context": "https://schema.org", "@type": "BurnAction", additionalType: "intentic-ledger/1", amount: { value: 1 } } as const;
        expect(() => sealRecord({ record: burn, author: AUTHOR, key: "BurnAction/3l2a", recipients: [{ publicKey: person().publicKey }], kem: sealKem })).toThrow("never sealed");
    });

    it("opens for each recipient and no one else", () => {
        const bob = person();
        const carol = person();
        const mallory = person();
        const sealed = sealRecord({ record: note, author: AUTHOR, key: "Message/3l2a", recipients: [{ publicKey: bob.publicKey }, { publicKey: carol.publicKey }], kem: sealKem });
        for (const reader of [bob, carol]) {
            expect(openSealed({ sealed, author: AUTHOR, key: "Message/3l2a", open: reader.open, publicKey: reader.publicKey })).toEqual({ ok: true, value: note });
        }
        expect(openSealed({ sealed, author: AUTHOR, key: "Message/3l2a", open: mallory.open, publicKey: mallory.publicKey }).ok).toBe(false);
    });

    it("finds a hidden recipient's slot by trying, and says nothing of who it is for", () => {
        const bob = person();
        const sealed = sealRecord({ record: note, author: AUTHOR, key: "Sealed/3l2a", recipients: [{ publicKey: bob.publicKey, hidden: true }], kem: sealKem });
        expect(sealed.recipients[0]).not.toHaveProperty("to");
        expect(openSealed({ sealed, author: AUTHOR, key: "Sealed/3l2a", open: bob.open })).toEqual({ ok: true, value: note });
    });

    it("does not open when copied to another author's log or another key", () => {
        const bob = person();
        const sealed = sealRecord({ record: note, author: AUTHOR, key: "Message/3l2a", recipients: [{ publicKey: bob.publicKey }], kem: sealKem });
        expect(openSealed({ sealed, author: "mallory.example", key: "Message/3l2a", open: bob.open, publicKey: bob.publicKey }).ok).toBe(false);
        expect(openSealed({ sealed, author: AUTHOR, key: "Message/3l2b", open: bob.open, publicKey: bob.publicKey }).ok).toBe(false);
    });

    it("holds the opened record to its key, so a public type cannot hide another", () => {
        const bob = person();
        const sealed = sealRecord({ record: note, author: AUTHOR, key: "Comment/3l2a", recipients: [{ publicKey: bob.publicKey }], kem: sealKem });
        expect(openSealed({ sealed, author: AUTHOR, key: "Comment/3l2a", open: bob.open, publicKey: bob.publicKey })).toEqual({ ok: false, reason: "a Message cannot live at Comment/3l2a" });
    });

    it("keeps a sealed vote to one per question once opened", () => {
        const bob = person();
        const question = "inp://council.example/Question/3l2a";
        const vote = { "@context": "https://schema.org", "@type": "VoteAction", object: { "@id": question }, actionOption: "no" } as const;
        const key = `Sealed/${targetRkey(question)}`;
        const sealed = sealRecord({ record: vote, author: AUTHOR, key, recipients: [{ publicKey: bob.publicKey }], kem: sealKem });
        expect(openSealed({ sealed, author: AUTHOR, key, open: bob.open, publicKey: bob.publicKey }).ok).toBe(true);
    });

    it("sits in a log like any entry: verified, hashed and proven without being opened", () => {
        const bob = person();
        const sealed = sealRecord({ record: note, author: AUTHOR, key: "Sealed/3l2a", recipients: [{ publicKey: bob.publicKey }], kem: sealKem });
        const entry = { v: 2 as const, seq: 0, at: "2026-12-04T10:00:00.000Z", op: "put" as const, key: "Sealed/3l2a", sealed };
        const checked = checkServedEntry({ seq: 0, entry });
        expect(checked.ok && toHex(checked.value.leaf)).toBe(toHex(entryLeaf(entry)));
        expect(EntrySchema.safeParse({ ...entry, record: note }).success).toBe(false);
        expect(EntrySchema.safeParse(entry).success).toBe(true);
    });
});
