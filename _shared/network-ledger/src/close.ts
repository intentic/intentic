import { fromHex, leafHash, rootOf, toHex } from "@intentic/network-protocol";
import { z } from "zod";
import { quorumOf } from "./amounts.js";
import { CountSchema, EpochSchema, hashOf, Hex32Schema, HsigSigSchema, LedgerIdSchema, LogAccountSchema } from "./codec.js";
import { EntryProofSchema } from "./entries.js";
import { type HsigVerifier, verifyWitness } from "./signing.js";
import { type BatchHeaderSchema, CompactCertificateSchema, SignedBatchSchema, VoteSchema, VoteSignatureSchema, type WitnessSet, totalOf } from "./witness.js";

/* THE CLOSE OF AN EPOCH (README, Epoch close). When an epoch's time is up every witness of it stops voting, then:
   1. COMMIT: signs the hash of the reveal it is about to make, so no witness can shape its reveal on another's;
   2. REVEAL: signs its reveal: the length and head of its batch chain for the epoch (every vote it signed), the root and
      count of the certificates it holds, the state root its own inputs give, and its clock. It serves the inputs behind
      the reveal (its batches with their votes, its certificates, any evidence) at the inputs door;
   3. AGREE: the witnesses run a weighted Tendermint (Buchman, Kwon, Milosevic 2018) on one CLOSE VALUE: a set of
      committed reveals worth a quorum, and what the rules make of their inputs. Validity is deterministic: a witness
      prevotes a value only after fetching every input it names and recomputing it byte for byte (P2).
   A CLOSE CERTIFICATE is the value and precommits for it worth a quorum, in one round. It is what light clients trust. */

export const RevealSchema = z.strictObject({
    v: z.literal(1),
    kind: z.literal("reveal"),
    ledger: LedgerIdSchema,
    epoch: EpochSchema,
    witness: LogAccountSchema,
    salt: Hex32Schema.describe("32 random bytes, so the commit hides the reveal."),
    batches: CountSchema.describe("How many batches the witness signed in the epoch."),
    last: Hex32Schema.optional().describe("The hash of its last batch header; absent when it signed none."),
    certificates: z.strictObject({ count: CountSchema, root: Hex32Schema }).describe("certificatesCommitment of the certificates it holds, in compact form."),
    state: Hex32Schema.describe("The state root the rules give from its own inputs alone."),
    evidence: z.array(Hex32Schema).max(16).describe("Evidence items it serves among its inputs, by hash."),
    at: z.iso.datetime({ precision: 3 }).describe("Its clock when it revealed, to the millisecond."),
});
export type Reveal = z.infer<typeof RevealSchema>;

// A set of ids as one root: RFC 6962 over the 32 raw bytes of each id, ascending, each once.
export const certificateSetRoot = (ids: readonly string[]): string =>
    toHex(rootOf([...new Set(ids)].toSorted().map((id) => leafHash(fromHex(id) ?? new Uint8Array(32)))));

/* What a reveal commits its certificates to: the certificateSetRoot of their hashes in compact form (signers, batch
   references and proofs, not only the vote), and how many. The close reads who signed a certificate (step 3 convicts
   the witnesses that signed two certified children), so committing only the votes would let a reveal's inputs differ,
   signer for signer, between the nodes that fetch them, and those nodes compute different states from one value (P2). */
export const certificatesCommitment = (certificates: readonly z.infer<typeof CompactCertificateSchema>[]): Reveal["certificates"] => {
    const ids = [...new Set(certificates.map((certificate) => hashOf(certificate)))];
    return { count: ids.length, root: certificateSetRoot(ids) };
};

export const CommitSchema = z.strictObject({
    v: z.literal(1),
    kind: z.literal("commit"),
    ledger: LedgerIdSchema,
    epoch: EpochSchema,
    witness: LogAccountSchema,
    digest: Hex32Schema.describe("hashOf(the reveal)."),
});
export type Commit = z.infer<typeof CommitSchema>;

export const CloseValueSchema = z
    .strictObject({
        v: z.literal(1),
        kind: z.literal("close"),
        ledger: LedgerIdSchema,
        epoch: EpochSchema,
        previous: Hex32Schema.optional().describe("hashOf the previous epoch's close value; absent for epoch 0."),
        reveals: z
            .array(z.strictObject({ witness: LogAccountSchema, digest: Hex32Schema }))
            .min(1)
            .max(64)
            .describe("The reveals the close is computed from, by witness ascending; each digest the one its commit named."),
        state: Hex32Schema.describe("The agreed state root after the close."),
        closedAt: z.iso.datetime({ precision: 3 }).describe("The weighted median of the reveals' clocks: when the next epoch starts."),
    })
    .refine((value) => value.reveals.every((reveal, at) => at === 0 || (value.reveals[at - 1]?.witness ?? "") < reveal.witness), {
        message: "a close value lists each reveal once, by witness ascending",
    });
export type CloseValue = z.infer<typeof CloseValueSchema>;
// Remembered by identity: a close value is never changed once made, and the agreement asks for the id of every proposal
// at every message it receives.
const valueIds = new WeakMap<CloseValue, string>();
export const closeValueId = (value: CloseValue): string => {
    let id = valueIds.get(value);
    if (id === undefined) {
        id = hashOf(value);
        valueIds.set(value, id);
    }
    return id;
};

const round = z.number().int().min(0).max(1_000_000);

export const ProposalSchema = z.strictObject({
    v: z.literal(1),
    kind: z.literal("proposal"),
    ledger: LedgerIdSchema,
    epoch: EpochSchema,
    round,
    proposer: LogAccountSchema,
    value: CloseValueSchema,
    validRound: z.number().int().min(-1).max(1_000_000).describe("Tendermint's validRound: the round the value was last seen with a polka, or -1."),
});
const vote = <K extends "prevote" | "precommit">(kind: K) =>
    z.strictObject({
        v: z.literal(1),
        kind: z.literal(kind),
        ledger: LedgerIdSchema,
        epoch: EpochSchema,
        round,
        witness: LogAccountSchema,
        value: Hex32Schema.nullable().describe("closeValueId of the value, or null (Tendermint's nil)."),
    });
export const PrevoteSchema = vote("prevote");
export const PrecommitSchema = vote("precommit");
export type Precommit = z.infer<typeof PrecommitSchema>;

// Every close statement a witness signs (purpose `ledger.close`), and the same signed.
export const CloseStatementSchema = z.discriminatedUnion("kind", [CommitSchema, RevealSchema, ProposalSchema, PrevoteSchema, PrecommitSchema]);
export type CloseStatement = z.infer<typeof CloseStatementSchema>;
export const SignedCloseSchema = z.strictObject({ statement: CloseStatementSchema, sig: HsigSigSchema });
export type SignedClose = z.infer<typeof SignedCloseSchema>;

// What a witness serves behind its reveal at the inputs door, one page at a time: its own batches with their votes, the
// signed headers of other witnesses' batches its certificates cite, its certificates in compact form, the entries its
// votes and certificates name, and the evidence its reveal lists.
export const InputsSchema = z.strictObject({
    reveal: SignedCloseSchema,
    batches: z.array(z.strictObject({ batch: SignedBatchSchema, votes: z.array(VoteSchema).min(1).max(1_048_576) })).max(256),
    headers: z.array(SignedBatchSchema).max(4096),
    certificates: z.array(CompactCertificateSchema).max(65_536),
    entries: z.array(EntryProofSchema).max(65_536),
    evidence: z.array(z.lazy(() => EvidenceSchema)).max(16),
    next: z.string().max(256).optional().describe("The cursor of the next page; absent on the last."),
});

export type Inputs = z.infer<typeof InputsSchema>;

export const CloseCertificateSchema = z
    .strictObject({
        value: CloseValueSchema,
        round,
        precommits: z.array(z.strictObject({ witness: LogAccountSchema, sig: HsigSigSchema })).min(1).max(64),
    })
    .refine((cert) => cert.precommits.every((part, at) => at === 0 || (cert.precommits[at - 1]?.witness ?? "") < part.witness), {
        message: "a close certificate lists each witness once, in ascending order",
    });
export type CloseCertificate = z.infer<typeof CloseCertificateSchema>;

// The precommit a close certificate's signature from `witness` is over.
export const precommitOf = (cert: CloseCertificate, witness: string): Precommit => ({
    v: 1,
    kind: "precommit",
    ledger: cert.value.ledger,
    epoch: cert.value.epoch,
    round: cert.round,
    witness,
    value: closeValueId(cert.value),
});

export type CloseCheck = { readonly ok: true; readonly weight: number } | { readonly ok: false; readonly reason: string };
// Whether a close certificate proves its value under the epoch's witness set: every signer a member, every signature its
// precommit for this value in this round, and their weight a quorum.
export const checkCloseCertificate = async (cert: CloseCertificate, set: WitnessSet, verify: HsigVerifier): Promise<CloseCheck> => {
    if (set.epoch !== cert.value.epoch) {
        return { ok: false, reason: `the set is epoch ${set.epoch}'s, the close epoch ${cert.value.epoch}'s` };
    }
    let weight = 0;
    // Each signer counts once: the schema's ascending order says so only for a certificate that was parsed.
    const seen = new Set<string>();
    for (const part of cert.precommits) {
        const member = set.members.find((candidate) => candidate.witness === part.witness);
        if (member === undefined) {
            return { ok: false, reason: `${part.witness} is not a witness of epoch ${set.epoch}` };
        }
        if (seen.has(part.witness)) {
            return { ok: false, reason: `${part.witness} precommits twice in the certificate` };
        }
        seen.add(part.witness);
        if (!(await verifyWitness(verify, member.key, "ledger.close", precommitOf(cert, part.witness), part.sig))) {
            return { ok: false, reason: `${part.witness}'s precommit does not verify` };
        }
        weight += member.weight;
    }
    return weight >= quorumOf(totalOf(set)) ? { ok: true, weight } : { ok: false, reason: `the precommits hold ${weight} of ${totalOf(set)}, not more than two thirds` };
};

// The proposer of a round: the epoch's members ordered by SHA-256 of (ledger, epoch, witness), taken in turn by round.
export const proposerOf = (ledger: string, set: WitnessSet, roundNumber: number): string | undefined => {
    const order = set.members.map((member) => ({ witness: member.witness, key: hashOf({ ledger, epoch: set.epoch, witness: member.witness }) })).toSorted((a, b) => (a.key < b.key ? -1 : 1));
    return order[roundNumber % Math.max(order.length, 1)]?.witness;
};

// The close's clock: the weighted median of the reveals' clocks (the smallest `at` whose cumulative weight passes half).
// With faulty weight below a third of a quorum's, it lies between two honest clocks.
export const weightedMedian = (clocks: readonly { readonly at: string; readonly weight: number }[]): string | undefined => {
    const sorted = clocks.toSorted((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const total = sorted.reduce((sum, clock) => sum + clock.weight, 0);
    let seen = 0;
    for (const clock of sorted) {
        seen += clock.weight;
        if (2 * seen > total) {
            return clock.at;
        }
    }
    return undefined;
};

// Who signed a close statement, and the slot it fills: commits and reveals one per epoch, the rest one per round. Two
// different statements in one slot by one witness is double-close.
export const signerOf = (statement: CloseStatement): string => (statement.kind === "proposal" ? statement.proposer : statement.witness);
const roundOf = (statement: CloseStatement): number => (statement.kind === "commit" || statement.kind === "reveal" ? -1 : statement.round);
export const sameSlot = (first: CloseStatement, second: CloseStatement): boolean =>
    first.kind === second.kind && first.ledger === second.ledger && first.epoch === second.epoch && signerOf(first) === signerOf(second) && roundOf(first) === roundOf(second);

/* EVIDENCE: what proves a witness broke a rule no honest witness breaks. Each is checkable alone against the epoch's set
   and goes on the ledger through a reveal's `evidence` (README, Accountability). */
const signedVote = z.strictObject({ vote: VoteSchema, signature: VoteSignatureSchema });
export const DoubleVoteSchema = z
    .strictObject({ kind: z.literal("double-vote"), ledger: LedgerIdSchema, witness: LogAccountSchema, first: signedVote, second: signedVote })
    .refine(
        ({ first, second }) =>
            first.vote.epoch === second.vote.epoch && first.vote.account === second.vote.account && first.vote.height === second.vote.height && first.vote.entry !== second.vote.entry,
        { message: "two votes at one height of one account in one epoch, for different entries" },
    );
export const DoubleBatchSchema = z
    .strictObject({ kind: z.literal("double-batch"), ledger: LedgerIdSchema, witness: LogAccountSchema, first: SignedBatchSchema, second: SignedBatchSchema })
    .refine(({ first, second }) => first.header.epoch === second.header.epoch && first.header.number === second.header.number && hashOf(first.header) !== hashOf(second.header), {
        message: "two different batches with one number in one epoch",
    });
export const HiddenBatchSchema = z.strictObject({
    kind: z.literal("hidden-batch"),
    ledger: LedgerIdSchema,
    witness: LogAccountSchema,
    reveal: SignedCloseSchema,
    batch: SignedBatchSchema.describe("A batch the reveal left out: numbered past its count, or the last one but not its head."),
});
export const DoubleCloseSchema = z
    .strictObject({ kind: z.literal("double-close"), ledger: LedgerIdSchema, witness: LogAccountSchema, first: SignedCloseSchema, second: SignedCloseSchema })
    .refine(({ witness, first, second }) => signerOf(first.statement) === witness && sameSlot(first.statement, second.statement) && hashOf(first.statement) !== hashOf(second.statement), {
        message: "two different statements by the witness in one slot",
    });
export const EvidenceSchema = z.union([DoubleVoteSchema, DoubleBatchSchema, HiddenBatchSchema, DoubleCloseSchema]);
export type Evidence = z.infer<typeof EvidenceSchema>;

// Whether a batch is one the reveal left out (the rest of HiddenBatch's check is the two signatures).
export const isHidden = (reveal: Reveal, batch: z.infer<typeof BatchHeaderSchema>, batchId: string): boolean =>
    batch.epoch === reveal.epoch && batch.witness === reveal.witness && (batch.number >= reveal.batches || (batch.number === reveal.batches - 1 && batchId !== reveal.last));
