import { canonicalBytes, fromBase64, fromHex, type Hash, leafHash, rootOf, toHex, verifyInclusion } from "@intentic/network-protocol";
import { z } from "zod";
import {
    AccountSchema,
    CountSchema,
    EpochSchema,
    hashOf,
    Hex32Schema,
    HsigSigSchema,
    LedgerIdSchema,
    LogAccountSchema,
    type HsigPublicKey,
} from "./codec.js";
import { quorumOf } from "./amounts.js";
import { EntryProofSchema } from "./entries.js";
import { type HsigVerifier, verifyWitness } from "./signing.js";

/* WHAT A WITNESS SIGNS WHILE AN EPOCH RUNS, and what a certificate is.
   A VOTE names one entry of one account's chain: the epoch, the account, the entry's height and id, the entry before
   it, and for a log account the checkpoint it was shown in and the key that checkpoint verified under (the key the
   state pins for the account, as the chain before the entry leaves it). A witness never votes for two different entries at one
   height of one account in one epoch.
   Votes are not signed one by one (an hsig/1 signature is 4.7 KB): a witness gathers them into a BATCH, an RFC 6962
   tree over each vote's leaf (0x00 and its canonical JSON), and signs the batch's header. A witness's batches of an
   epoch form a hash chain by number, which its close reveal commits to, so it cannot later deny a vote it signed.
   A CERTIFICATE is a vote and signatures from witnesses worth more than two thirds of the epoch's weight, each signature
   being that witness's signed batch header and the vote's inclusion proof in that batch. Witnesses batch as they like:
   each signature carries its own header and path, and all prove the same vote. */

const Base64Hash = z.string().regex(/^[A-Za-z0-9+/]{43}=$/u, "a SHA-256 hash in standard base64");

export const VoteSchema = z.strictObject({
    v: z.literal(1),
    kind: z.literal("vote"),
    ledger: LedgerIdSchema,
    epoch: EpochSchema,
    account: AccountSchema,
    height: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    entry: Hex32Schema,
    previous: Hex32Schema.optional().describe("The entry at height - 1; absent at height 1."),
    anchor: z
        .strictObject({
            seq: CountSchema,
            size: CountSchema,
            root: Hex32Schema,
            key: Hex32Schema.describe("hashOf the hsig/1 key the checkpoint verified under: the account's checkpoint key in force at the entry's place."),
        })
        .optional()
        .describe("A log account's: the entry's position, and the size and root of the checkpoint it was shown in, and the key that signed it."),
});
export type Vote = z.infer<typeof VoteSchema>;

export const BatchHeaderSchema = z.strictObject({
    v: z.literal(1),
    kind: z.literal("batch"),
    ledger: LedgerIdSchema,
    epoch: EpochSchema,
    witness: LogAccountSchema,
    number: CountSchema.describe("0 for the witness's first batch of the epoch, then one more each."),
    count: z.number().int().min(1).max(1_048_576),
    root: Hex32Schema.describe("The RFC 6962 root over the votes' leaves, in the batch's order."),
    previous: Hex32Schema.optional().describe("The hash of the witness's batch header before this one in the epoch; absent for number 0."),
});
export type BatchHeader = z.infer<typeof BatchHeaderSchema>;
export const SignedBatchSchema = z.strictObject({ header: BatchHeaderSchema, sig: HsigSigSchema });
export type SignedBatch = z.infer<typeof SignedBatchSchema>;

export const voteLeaf = (vote: Vote): Hash => leafHash(canonicalBytes(vote));

const splitOf = (n: number): number => {
    let k = 1;
    while (k * 2 < n) {
        k *= 2;
    }
    return k;
};

interface Proven {
    readonly root: Hash;
    readonly proofs: Hash[][];
}
// Every leaf's RFC 6962 audit path (network-protocol's inclusionProof, for each index) in one pass over the tree, so a
// batch of n votes costs n log n hashes, not n².
export const inclusionProofs = (leaves: readonly Hash[]): Proven => {
    const [only] = leaves;
    if (leaves.length <= 1) {
        return { root: only ?? rootOf([]), proofs: leaves.map(() => []) };
    }
    const k = splitOf(leaves.length);
    const left = inclusionProofs(leaves.slice(0, k));
    const right = inclusionProofs(leaves.slice(k));
    for (const proof of left.proofs) {
        proof.push(right.root);
    }
    for (const proof of right.proofs) {
        proof.push(left.root);
    }
    return { root: rootOf([left.root, right.root]), proofs: [...left.proofs, ...right.proofs] };
};
export const voteId = (vote: Vote): string => hashOf(vote);
export const batchRoot = (votes: readonly Vote[]): string => toHex(rootOf(votes.map((vote) => voteLeaf(vote))));
export const batchHash = (header: BatchHeader): string => hashOf(header);

// One witness's part of a certificate.
export const VoteSignatureSchema = z.strictObject({
    witness: LogAccountSchema,
    batch: BatchHeaderSchema,
    sig: HsigSigSchema,
    index: CountSchema.describe("The vote's place in the batch."),
    proof: z.array(Base64Hash).max(20).describe("The vote's inclusion proof in the batch's tree."),
});
export type VoteSignature = z.infer<typeof VoteSignatureSchema>;

export const CertificateSchema = z
    .strictObject({ vote: VoteSchema, signatures: z.array(VoteSignatureSchema).min(1).max(64) })
    .refine((cert) => cert.signatures.every((sig, at) => at === 0 || (cert.signatures[at - 1]?.witness ?? "") < sig.witness), {
        message: "a certificate lists each witness once, in ascending order",
    });
export type Certificate = z.infer<typeof CertificateSchema>;

/* The same certificate as witnesses keep and exchange it in bulk: each signature names its batch by hash instead of
   carrying the header and its 4.7 KB signature, which travel once per batch beside it (InputsSchema `headers`). */
export const CompactSignatureSchema = z.strictObject({
    witness: LogAccountSchema,
    batch: Hex32Schema.describe("batchHash of the signed batch header, served beside it."),
    index: CountSchema,
    proof: z.array(Base64Hash).max(20),
});
export const CompactCertificateSchema = z
    .strictObject({ vote: VoteSchema, signatures: z.array(CompactSignatureSchema).min(1).max(64) })
    .refine((cert) => cert.signatures.every((sig, at) => at === 0 || (cert.signatures[at - 1]?.witness ?? "") < sig.witness), {
        message: "a certificate lists each witness once, in ascending order",
    });
export type CompactCertificate = z.infer<typeof CompactCertificateSchema>;

// A witness set as the agreed state holds it for one epoch (state.ts SetLeaf).
export interface WitnessSet {
    readonly epoch: number;
    readonly members: readonly { readonly witness: string; readonly weight: number; readonly key: HsigPublicKey }[];
}
export const totalOf = (set: WitnessSet): number => set.members.reduce((sum, member) => sum + member.weight, 0);

export type CertificateCheck = { readonly ok: true; readonly weight: number } | { readonly ok: false; readonly reason: string };

// Whether a certificate proves its vote: every signer a member of the vote's epoch's set, its batch of that epoch and its
// own, the vote in the batch at the place it says, the header signed, and the signers' weight a quorum.
export const checkCertificate = async (cert: Certificate, set: WitnessSet, verify: HsigVerifier): Promise<CertificateCheck> => {
    if (set.epoch !== cert.vote.epoch) {
        return { ok: false, reason: `the set is epoch ${set.epoch}'s, the vote epoch ${cert.vote.epoch}'s` };
    }
    const leaf = voteLeaf(cert.vote);
    let weight = 0;
    // Each signer counts once: the schema's ascending order says so only for a certificate that was parsed.
    const seen = new Set<string>();
    for (const part of cert.signatures) {
        const member = set.members.find((candidate) => candidate.witness === part.witness);
        if (member === undefined) {
            return { ok: false, reason: `${part.witness} is not a witness of epoch ${set.epoch}` };
        }
        if (seen.has(part.witness)) {
            return { ok: false, reason: `${part.witness} signs the certificate twice` };
        }
        seen.add(part.witness);
        if (part.batch.witness !== part.witness || part.batch.epoch !== cert.vote.epoch || part.batch.ledger !== cert.vote.ledger) {
            return { ok: false, reason: `${part.witness}'s batch is not its own for this epoch and ledger` };
        }
        const proof = part.proof.map((hash) => fromBase64(hash));
        const root = fromHex(part.batch.root) ?? new Uint8Array(32);
        const hashes = proof.filter((hash): hash is Hash => hash?.length === 32);
        if (hashes.length !== proof.length || !verifyInclusion(part.index, part.batch.count, leaf, hashes, root)) {
            return { ok: false, reason: `the vote is not in ${part.witness}'s batch where it says` };
        }
        if (!(await verifyWitness(verify, member.key, "ledger.batch", part.batch, part.sig))) {
            return { ok: false, reason: `${part.witness}'s batch signature does not verify` };
        }
        weight += member.weight;
    }
    return weight >= quorumOf(totalOf(set)) ? { ok: true, weight } : { ok: false, reason: `the signers hold ${weight} of ${totalOf(set)}, not more than two thirds` };
};

/* THE DOORS' BODIES (README, Doors). A certify request carries the entry, the certificates (with their entries) of every
   entry between the head the witness knows and this entry's `previous`, and for an account the last close left pending,
   a late certificate from the epoch before. */
export const ChainLinkSchema = z.strictObject({ certificate: CertificateSchema, entry: EntryProofSchema });
export type ChainLink = z.infer<typeof ChainLinkSchema>;
export const CertifyRequestSchema = z.strictObject({
    v: z.literal(1),
    ledger: LedgerIdSchema,
    epoch: EpochSchema,
    entry: EntryProofSchema,
    chain: z.array(ChainLinkSchema).max(16),
});
export type CertifyRequest = z.infer<typeof CertifyRequestSchema>;

export const REFUSALS = [
    "not-a-witness",
    "wrong-epoch",
    "closing",
    "unknown-ledger",
    "malformed",
    "proof",
    "signature",
    "not-head",
    "unregistered",
    "conflict",
    "frozen",
    "pending",
    "uncovered",
    "fee",
    "transfers-off",
    "not-allowed",
    "not-counting",
    "verifier-cap",
    "proposal-closed",
    "busy",
] as const;
export type Refusal = (typeof REFUSALS)[number];
export const CertifyResponseSchema = z.discriminatedUnion("ok", [
    z.strictObject({ ok: z.literal(true), vote: VoteSchema, signature: VoteSignatureSchema }),
    z.strictObject({ ok: z.literal(false), reason: z.enum(REFUSALS) }),
]);

export const LodgeRequestSchema = z.strictObject({ v: z.literal(1), ledger: LedgerIdSchema, links: z.array(ChainLinkSchema).min(1).max(64) });
export const LodgeResponseSchema = z.strictObject({
    accepted: z.array(Hex32Schema).max(64),
    refused: z.array(z.strictObject({ entry: Hex32Schema, reason: z.enum(REFUSALS) })).max(64),
});

// Two entries of one account at one height: what makes a witness stop voting for the account until the epoch ends.
export const OwnerEquivocationSchema = z
    .strictObject({ kind: z.literal("owner-equivocation"), ledger: LedgerIdSchema, account: AccountSchema, first: EntryProofSchema, second: EntryProofSchema })
    .refine((proof) => hashOf(proof.first) !== hashOf(proof.second), { message: "two different entries" });
