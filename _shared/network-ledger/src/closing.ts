import { bodyKey } from "./chain.js";
import { certificatesCommitment, type CloseValue, closeValueId, type Commit, type Evidence, type Inputs, type Reveal, type SignedClose } from "./close.js";
import { closeValueOf, type CloseResult, computeClose, listsQuorum } from "./compute.js";
import type { Verdict } from "@intentic/network-protocol";
import { hashOf } from "./codec.js";
import type { EntryProof } from "./entries.js";
import { evidenceEpoch } from "./evidence.js";
import { type CloseContext, type VerifiedReveal, verifyReveal, verifyRevealInputs } from "./listing.js";
import type { LedgerState } from "./ledger.js";
import type { HsigVerifier, WitnessSigner } from "./signing.js";
import { batchHash, type CompactCertificate, type SignedBatch } from "./witness.js";
import { EVIDENCE_PER_REVEAL, type WitnessState } from "./witness-node.js";

/* A WITNESS AT THE CLOSE (README, Commit, reveal, inputs; Agreeing on the close): the inputs behind its reveal, the
   reveal whose `state` its own inputs give, the commit to it, and the judge that decides which close values it may
   prevote: every listed reveal committed, its inputs fetched and verified, the state and clock recomputed. */

const ZERO = "0".repeat(64);

// The evidence a reveal lists: what the close of the witness's epoch takes (about it or the epoch before), at most
// EVIDENCE_PER_REVEAL. Listing anything else would make the witness's own reveal unlistable.
const revealable = (state: WitnessState): Evidence[] =>
    [...state.evidence.values()]
        .filter((item) => {
            const epoch = evidenceEpoch(item);
            return epoch === state.epoch || epoch === state.epoch - 1;
        })
        .slice(0, EVIDENCE_PER_REVEAL);

// What the witness serves behind its reveal: its batches, the headers its certificates cite, its certificates in
// compact form, the body behind each of its votes and certificates (by id and anchor), and its evidence.
export const inputsOf = (state: WitnessState, reveal: SignedClose): Inputs => {
    const headers = new Map<string, SignedBatch>();
    const own = new Set(state.batches.map(({ batch }) => batchHash(batch.header)));
    const certificates: CompactCertificate[] = [];
    const named = new Set<string>();
    for (const certificate of state.certificates.values()) {
        for (const part of certificate.signatures) {
            const id = batchHash(part.batch);
            if (!own.has(id)) {
                headers.set(id, { header: part.batch, sig: part.sig });
            }
        }
        certificates.push({ vote: certificate.vote, signatures: certificate.signatures.map((part) => ({ witness: part.witness, batch: batchHash(part.batch), index: part.index, proof: part.proof })) });
        named.add(bodyKey(certificate.vote.entry, certificate.vote.anchor));
    }
    for (const { votes } of state.batches) {
        for (const vote of votes) {
            named.add(bodyKey(vote.entry, vote.anchor));
        }
    }
    const entries = new Map<string, EntryProof>();
    for (const key of named) {
        const proof = state.entries.get(key);
        if (proof !== undefined) {
            entries.set(hashOf(proof), proof);
        }
    }
    return {
        reveal,
        batches: state.batches.map(({ batch, votes }) => ({ batch, votes: [...votes] })),
        headers: [...headers.values()],
        certificates,
        entries: [...entries.values()],
        evidence: revealable(state),
    };
};

/* The inputs behind a reveal about to be made, the reveal unsigned and its `state` not yet computed: its batch chain, the
   commitment to its certificates (in the compact form it serves them) and the evidence it lists. Its open votes must be
   sealed first: a vote outside every batch is not revealed. */
export interface DraftReveal {
    readonly reveal: Reveal;
    readonly inputs: Inputs;
}
export const draftInputs = (state: WitnessState, at: string, salt: string): DraftReveal => {
    const last = state.batches.at(-1);
    const draft: Reveal = {
        v: 1,
        kind: "reveal",
        ledger: state.ledger,
        epoch: state.epoch,
        witness: state.self,
        salt,
        batches: state.batches.length,
        certificates: { count: 0, root: ZERO },
        state: ZERO,
        evidence: [],
        at,
    };
    if (last !== undefined) {
        draft.last = batchHash(last.batch.header);
    }
    const inputs = inputsOf(state, { statement: draft, sig: { hsig: "" } });
    const reveal: Reveal = { ...draft, certificates: certificatesCommitment(inputs.certificates), evidence: inputs.evidence.map((item) => hashOf(item)) };
    return { reveal, inputs: { ...inputs, reveal: { statement: reveal, sig: { hsig: "" } } } };
};

export interface Revealed {
    readonly commit: SignedClose;
    readonly reveal: SignedClose;
    readonly inputs: Inputs;
    readonly verified: VerifiedReveal;
    readonly result: CloseResult;
}

// The witness's commit and reveal: its batch chain, its certificate set, its evidence and the state root a close listing
// its reveal alone gives. Its open votes must be sealed first: a vote outside every batch is not revealed.
export const revealAndCommit = async (state: WitnessState, ctx: CloseContext, at: string, salt: string, sign: WitnessSigner, verify: HsigVerifier): Promise<Revealed> => {
    const weight = state.set.members.find((member) => member.witness === state.self)?.weight ?? 0;
    const { reveal: draft, inputs: unsigned } = draftInputs(state, at, salt);
    const own = await verifyRevealInputs(state.agreed, ctx, unsigned, weight, verify);
    if (!own.ok) {
        throw new Error(`the witness's own inputs do not verify: ${own.reason}`);
    }
    const result = computeClose(state.agreed, ctx, [own.value]);
    const reveal: Reveal = { ...draft, state: result.root };
    const commit: Commit = { v: 1, kind: "commit", ledger: state.ledger, epoch: state.epoch, witness: state.self, digest: hashOf(reveal) };
    const signedReveal: SignedClose = { statement: reveal, sig: await sign("ledger.close", reveal) };
    const inputs = { ...unsigned, reveal: signedReveal };
    return { commit: { statement: commit, sig: await sign("ledger.close", commit) }, reveal: signedReveal, inputs, verified: { ...own.value, reveal, digest: hashOf(reveal) }, result };
};

/* What one witness knows of a close: the commits and the reveals with their inputs it has, each reveal verified once,
   the single computations scoring needs (shareable: `singles` is a pure function of S and the reveal), and every value
   it has judged. */
export interface CloseJudge {
    readonly S: LedgerState;
    readonly ctx: CloseContext;
    readonly verify: HsigVerifier;
    // Every digest each witness committed to: a witness that signed two commits (double-close) has either reveal listed
    // by whoever holds it, so no honest witness's verdict depends on which commit reached it first.
    readonly commits: Map<string, Set<string>>;
    readonly reveals: Map<string, { readonly inputs: Inputs; readonly verified: VerifiedReveal | undefined }>;
    readonly singles: Map<string, string>;
    // Close computations by the reveals they list, and reveals' inputs checked against the agreed state: shareable like
    // `singles`, for a host running several replicas from one agreed state.
    readonly unions: Map<string, CloseResult>;
    readonly checks: WeakMap<Inputs, Verdict<VerifiedReveal>>;
    readonly values: Map<string, { readonly valid: boolean; readonly result?: CloseResult }>;
}

export interface SharedWork {
    readonly singles: Map<string, string>;
    readonly unions: Map<string, CloseResult>;
    readonly checks: WeakMap<Inputs, Verdict<VerifiedReveal>>;
}

export const newCloseJudge = (S: LedgerState, ctx: CloseContext, verify: HsigVerifier, shared?: SharedWork): CloseJudge => ({
    S,
    ctx,
    verify,
    commits: new Map(),
    reveals: new Map(),
    singles: shared?.singles ?? new Map(),
    unions: shared?.unions ?? new Map(),
    checks: shared?.checks ?? new WeakMap(),
    values: new Map(),
});

// The witness's own reveal, as revealAndCommit made it: listable without verifying it again, and its single
// computation (scoring's) already done, since its `state` is that root.
export const noteOwnReveal = (judge: CloseJudge, revealed: Revealed): void => {
    judge.reveals.set(revealed.verified.witness, { inputs: revealed.inputs, verified: revealed.verified });
    judge.singles.set(`${judge.ctx.epoch}:${revealed.verified.digest}`, revealed.result.root);
};

// A commit seen (its signature checked by the caller).
export const noteCommit = (judge: CloseJudge, commit: Commit): void => {
    if (commit.ledger === judge.ctx.ledger && commit.epoch === judge.ctx.epoch) {
        const digests = judge.commits.get(commit.witness) ?? new Set<string>();
        digests.add(commit.digest);
        judge.commits.set(commit.witness, digests);
    }
};

/* A reveal's inputs fetched: verified once per copy. Only inputs that verify are kept: a copy that does not may be one a
   relay damaged (a header signature changed, a body left out), and keeping it would make the witness refuse every
   value listing that reveal for good, while the witnesses that fetched a sound copy accept them. A failure is
   therefore no verdict on the reveal: the witness keeps asking for it. */
export const noteInputs = async (judge: CloseJudge, inputs: Inputs): Promise<VerifiedReveal | undefined> => {
    const said = inputs.reveal.statement;
    if (said.kind !== "reveal") {
        return undefined;
    }
    const known = judge.reveals.get(said.witness);
    if (known !== undefined) {
        return known.verified;
    }
    const check = judge.checks.get(inputs) ?? (await verifyReveal(judge.S, judge.ctx, inputs, judge.verify));
    judge.checks.set(inputs, check);
    if (!check.ok) {
        return undefined;
    }
    judge.reveals.set(said.witness, { inputs, verified: check.value });
    return check.value;
};

const listable = (judge: CloseJudge, witness: string): VerifiedReveal | undefined => {
    const known = judge.reveals.get(witness)?.verified;
    return known !== undefined && judge.commits.get(witness)?.has(known.digest) === true ? known : undefined;
};

const singleRoot = (judge: CloseJudge, reveal: VerifiedReveal): string => {
    const key = `${judge.ctx.epoch}:${reveal.digest}`;
    let root = judge.singles.get(key);
    if (root === undefined) {
        root = computeClose(judge.S, judge.ctx, [reveal]).root;
        judge.singles.set(key, root);
    }
    return root;
};

interface Computed {
    readonly value: CloseValue;
    readonly result: CloseResult;
}
const compute = (judge: CloseJudge, listed: readonly VerifiedReveal[]): Computed => {
    const key = `${judge.ctx.epoch}:${judge.ctx.previous ?? ""}:${listed
        .map((reveal) => reveal.digest)
        .toSorted()
        .join(",")}`;
    let result = judge.unions.get(key);
    if (result === undefined) {
        const singles = new Map(listed.map((reveal) => [reveal.witness, singleRoot(judge, reveal)]));
        result = computeClose(judge.S, judge.ctx, listed, singles);
        judge.unions.set(key, result);
    }
    return { value: closeValueOf(judge.ctx, listed, result.root), result };
};

// What an honest proposer offers with no valid value: every committed reveal whose inputs it verified, if together worth
// a quorum.
export const proposeValue = (judge: CloseJudge): CloseValue | undefined => {
    const listed = [...judge.reveals.keys()].flatMap((witness) => {
        const reveal = listable(judge, witness);
        return reveal === undefined ? [] : [reveal];
    });
    if (!listsQuorum(judge.S, judge.ctx.epoch, listed.map((reveal) => reveal.witness))) {
        return undefined;
    }
    const { value, result } = compute(judge, listed);
    judge.values.set(closeValueId(value), { valid: true, result });
    return value;
};

// The reveals a value lists that this witness cannot list yet (not fetched, not verified, not the one it holds, or its
// commit not seen): what it must fetch before it can prevote.
export const missingFor = (judge: CloseJudge, value: CloseValue): string[] =>
    value.reveals.filter((reveal) => listable(judge, reveal.witness)?.digest !== reveal.digest).map((reveal) => reveal.witness);

// Whether a value lists each reveal once, by witness ascending (CloseValueSchema's refinement, which a value that was
// never parsed does not carry): a witness listed twice would count its weight twice toward the quorum.
const listsOnce = (value: CloseValue): boolean => value.reveals.every((reveal, at) => at === 0 || (value.reveals[at - 1]?.witness ?? "") < reveal.witness);

/* Whether a value is valid, as far as this witness can tell now (README, Validity is deterministic): of this close, after
   the last one, its reveals committed and worth a quorum, each verified, and its state and clock what they compute to.
   Undefined while an input is missing: the witness prevotes nil and keeps fetching. */
export const judgeValue = (judge: CloseJudge, value: CloseValue): boolean | undefined => {
    const id = closeValueId(value);
    const known = judge.values.get(id);
    if (known !== undefined) {
        return known.valid;
    }
    if (value.ledger !== judge.ctx.ledger || value.epoch !== judge.ctx.epoch || value.previous !== judge.ctx.previous || !listsOnce(value)) {
        judge.values.set(id, { valid: false });
        return false;
    }
    // A reveal not yet held, held in another version, or whose commit has not arrived is a missing input, not a reason
    // to refuse the value for good: the verdict waits (README, Validity is deterministic).
    if (missingFor(judge, value).length > 0) {
        return undefined;
    }
    const listed = value.reveals.flatMap(({ witness }) => {
        const reveal = listable(judge, witness);
        return reveal === undefined ? [] : [reveal];
    });
    if (!listsQuorum(judge.S, judge.ctx.epoch, value.reveals.map((reveal) => reveal.witness))) {
        judge.values.set(id, { valid: false });
        return false;
    }
    const computed = compute(judge, listed);
    const valid = closeValueId(computed.value) === id;
    judge.values.set(id, valid ? { valid, result: computed.result } : { valid });
    return valid;
};
