import { CheckpointSchema, EntrySchema, entryLeaf, type Entry, toHex } from "@intentic/network-protocol";
import { z } from "zod";
import { hashOf, HsigPublicKeySchema, HsigSigSchema, LogAccountSchema, PersonhoodAccountSchema } from "./codec.js";
import { ConsensusRecordSchema } from "./records.js";

/* AN ENTRY OF AN ACCOUNT'S CHAIN, in either of its two forms, and how it is named.
   - A LOG entry is an intentic-network/2 entry (a `put` of a consensus-tier record) in its author's log. Its id is its
     RFC 6962 leaf hash. It is shown with the author's signed checkpoint, its inclusion proof, and a consistency proof
     from the checkpoint its chain's head was certified at, so a witness sees that the log only grew.
   - A KEY-CHAIN entry belongs to a personhood account: `{ v, account, key?, record, sig }`, signed whole (but for `sig`)
     with the account's hsig/1 key under the domain `intentic-ledger/1:entry`. Its id is SHA-256 of that unsigned body,
     so a client that signs the same body twice has made one entry, not two. `key` is the account's public key, carried
     until the agreed state holds it (an attestation names it, or the account's first entry brings it). */

const Base64Hash = z.string().regex(/^[A-Za-z0-9+/]{43}=$/u, "a SHA-256 hash in standard base64");
const PROOF_MAX = 64;

export const KeyChainEntrySchema = z.strictObject({
    v: z.literal(1),
    account: PersonhoodAccountSchema,
    key: HsigPublicKeySchema.optional(),
    record: ConsensusRecordSchema,
    sig: HsigSigSchema,
});
export type KeyChainEntry = z.infer<typeof KeyChainEntrySchema>;

// The body a key-chain entry's signature is over (signing.ts KEY_CHAIN_DOMAIN), and its id.
export const unsignedKeyChainEntry = ({ sig: _sig, ...unsigned }: KeyChainEntry): Omit<KeyChainEntry, "sig"> => unsigned;
export const keyChainEntryId = (entry: KeyChainEntry): string => hashOf(unsignedKeyChainEntry(entry));

export const LogEntryProofSchema = z.strictObject({
    account: LogAccountSchema,
    entry: EntrySchema,
    checkpoint: CheckpointSchema,
    inclusion: z.array(Base64Hash).max(PROOF_MAX).describe("The entry's inclusion proof in the checkpoint's tree."),
    consistency: z.array(Base64Hash).max(PROOF_MAX).describe("From the checkpoint the account's head was certified at, to this one."),
});
export type LogEntryProof = z.infer<typeof LogEntryProofSchema>;
export const logEntryId = (entry: Entry): string => toHex(entryLeaf(entry));

// An entry as a request carries it: which form, and the form.
export const EntryProofSchema = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("log"), log: LogEntryProofSchema }),
    z.strictObject({ kind: z.literal("key"), key: KeyChainEntrySchema }),
]);
export type EntryProof = z.infer<typeof EntryProofSchema>;
