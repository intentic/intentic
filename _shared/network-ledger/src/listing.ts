import { fail, pass, type Verdict } from "@intentic/network-protocol";
import { bodyKey, bodyMatchesAnchor, type ChainEntry, keyDigest, operatorSigned, readEntry, readLogBody } from "./chain.js";
import { certificatesCommitment, type Inputs, type Reveal } from "./close.js";
import { hashOf, type HsigPublicKey } from "./codec.js";
import { checkEvidence } from "./evidence.js";
import { checkpointKeyOf, type LedgerState, rulesOf, witnessSetOf } from "./ledger.js";
import { checkpointSignedBy, type HsigVerifier, verifyWitness } from "./signing.js";
import { batchHash, batchRoot, type Certificate, checkCertificate, type SignedBatch, type Vote, voteId } from "./witness.js";

/* WHETHER A REVEAL CAN BE LISTED (README, The close value, step 1): every signature and proof in its inputs verifies, its
   batches are numbered from 0 and chained to the head it named, its certificates are the set it committed to, its
   evidence holds, and it is not dated before the epoch could end. What comes back depends only on the agreed state the
   close starts from and the inputs, so a node checks each reveal once, whatever value lists it. Async: every signature
   goes through the host's verifier. */

export interface CloseContext {
    readonly ledger: string;
    readonly epoch: number;
    // When epoch e ended (ms since 1970): the previous close's `closedAt` plus epochMs, or genesis's start plus epochMs.
    readonly epochEnd: number;
    // closeValueId of the previous close value; absent for epoch 0.
    readonly previous?: string;
}

export interface VerifiedCertificate {
    readonly vote: Vote;
    readonly voteId: string;
    readonly signers: readonly string[];
}

export interface VerifiedReveal {
    readonly witness: string;
    readonly weight: number;
    readonly reveal: Reveal;
    readonly digest: string;
    readonly votes: readonly Vote[];
    readonly certificates: readonly VerifiedCertificate[];
    // The bodies behind its votes and certificates: a body none of them names is not kept.
    readonly entries: readonly ChainEntry[];
    readonly evidence: readonly { readonly witness: string; readonly epoch: number; readonly hash: string }[];
    // The entries its votes and certificates name: what scoring counts as its own.
    readonly named: ReadonlySet<string>;
}

const NO_CHECKPOINT = (): boolean => false;

const verifyBatches = async (inputs: Inputs, reveal: Reveal, key: HsigPublicKey, verify: HsigVerifier): Promise<Verdict<Vote[]>> => {
    if (inputs.batches.length !== reveal.batches) {
        return fail(`it lists ${reveal.batches} batches and serves ${inputs.batches.length}`);
    }
    const votes: Vote[] = [];
    let previous: string | undefined;
    for (const [number, { batch, votes: own }] of inputs.batches.entries()) {
        const header = batch.header;
        const chained =
            header.ledger === reveal.ledger &&
            header.epoch === reveal.epoch &&
            header.witness === reveal.witness &&
            header.number === number &&
            header.previous === previous &&
            header.count === own.length &&
            own.every((vote) => vote.ledger === reveal.ledger && vote.epoch === reveal.epoch) &&
            header.root === batchRoot(own);
        if (!chained || !(await verifyWitness(verify, key, "ledger.batch", header, batch.sig))) {
            return fail(`its batch ${number} does not verify`);
        }
        previous = batchHash(header);
        votes.push(...own);
    }
    return previous === reveal.last ? pass(votes) : fail("its batch chain does not end where the reveal says");
};

/* The headers its certificates may cite, by batchHash: its own batches and the other witnesses' it serves. Nothing is
   verified here: each certificate's check verifies the headers it cites, and a header no certificate cites is ignored,
   so a reveal's verdict cannot turn on bytes the close never reads. */
const headersOf = (inputs: Inputs): Map<string, SignedBatch> => {
    const headers = new Map<string, SignedBatch>();
    for (const signed of inputs.headers) {
        headers.set(batchHash(signed.header), signed);
    }
    for (const { batch } of inputs.batches) {
        headers.set(batchHash(batch.header), batch);
    }
    return headers;
};

const verifyCertificates = async (S: LedgerState, ctx: CloseContext, inputs: Inputs, verify: HsigVerifier): Promise<Verdict<VerifiedCertificate[]>> => {
    const headers = headersOf(inputs);
    const out: VerifiedCertificate[] = [];
    for (const compact of inputs.certificates) {
        const epoch = compact.vote.epoch;
        const set = epoch === ctx.epoch || epoch === ctx.epoch - 1 ? witnessSetOf(S, epoch) : undefined;
        const parts = compact.signatures.map((part) => {
            const signed = headers.get(part.batch);
            return signed === undefined ? undefined : { witness: part.witness, batch: signed.header, sig: signed.sig, index: part.index, proof: part.proof };
        });
        const signatures = parts.filter((part) => part !== undefined);
        if (set === undefined || signatures.length !== parts.length) {
            return fail("a certificate cites a batch it does not serve");
        }
        const certificate: Certificate = { vote: compact.vote, signatures };
        if (!(await checkCertificate(certificate, set, verify)).ok) {
            return fail("a certificate does not verify");
        }
        out.push({ vote: compact.vote, voteId: voteId(compact.vote), signers: compact.signatures.map((part) => part.witness) });
    }
    const reveal = inputs.reveal.statement;
    const committed = certificatesCommitment(inputs.certificates);
    if (reveal.kind !== "reveal" || committed.count !== reveal.certificates.count || committed.root !== reveal.certificates.root) {
        return fail("its certificates are not the set it committed to");
    }
    return pass(out);
};

const readBody = async (S: LedgerState, ctx: CloseContext, proof: Inputs["entries"][number], verify: HsigVerifier): Promise<ChainEntry | undefined> => {
    if (proof.kind === "key") {
        const read = await readEntry(proof, ctx.ledger, S, { verify, checkpoint: NO_CHECKPOINT });
        return read.ok ? read.entry : undefined;
    }
    const entry = readLogBody(proof, ctx.ledger);
    // A registration's operator consent is checked as a witness checked it (under the operator's key in S): without it the
    // close would judge every registration unsigned and apply it as a no-op.
    return entry?.record["@type"] === "RegisterAction" ? { ...entry, operatorVerified: await operatorSigned(entry.record, entry.account, ctx.ledger, S, verify) } : entry;
};

const verifyEntries = async (S: LedgerState, ctx: CloseContext, inputs: Inputs, verify: HsigVerifier): Promise<Verdict<ChainEntry[]>> => {
    const entries: ChainEntry[] = [];
    for (const proof of inputs.entries) {
        const entry = await readBody(S, ctx, proof, verify);
        if (entry === undefined) {
            return fail("an entry it serves does not verify");
        }
        entries.push(entry);
    }
    return pass(entries);
};

/* The key a log vote's anchor names, as hsig/1 bytes: the account's pin in S, or the key of an AuthorizeAction the reveal
   votes for or certifies (a rotation, or a registration, earlier in the chain the vote builds on). Which of them is in
   force at the vote's place is the close's to say (compute.ts signedInForce); the digest fixes the key, so it does not
   matter which body brought it. */
const namedKey = (S: LedgerState, account: string, digest: string, entries: readonly ChainEntry[], named: ReadonlySet<string>): HsigPublicKey | undefined => {
    const pinned = checkpointKeyOf(S, account)?.key;
    if (pinned !== undefined && keyDigest(pinned) === digest) {
        return pinned;
    }
    for (const entry of entries) {
        if (entry.account === account && named.has(entry.id) && entry.record["@type"] === "AuthorizeAction" && keyDigest(entry.record.checkpointKey) === digest) {
            return entry.record.checkpointKey;
        }
    }
    return undefined;
};

// The first of `bodies` that matches the vote: its account, predecessor and anchor, and for a log entry a checkpoint
// `signer` signed.
const bodyFor = async (vote: Vote, bodies: readonly ChainEntry[], signer: HsigPublicKey | undefined, verify: HsigVerifier): Promise<ChainEntry | undefined> => {
    for (const entry of bodies) {
        if (entry.account !== vote.account || entry.record.previous !== vote.previous || !bodyMatchesAnchor(entry, vote.anchor)) {
            continue;
        }
        if (entry.proof.kind === "key" || (signer !== undefined && (await checkpointSignedBy(verify, signer, entry.proof.log.checkpoint)))) {
            return entry;
        }
    }
    return undefined;
};

/* Every vote and certificate the reveal holds comes with a body it matches (same entry, account and predecessor; for a
   log entry, a checkpoint of the account's log at the vote's anchor, the entry included in it, signed by the key the
   anchor names). The votes and certificates are fixed by the reveal's commitments; the bodies are not, so without this
   a reveal could be served with a body to one node and without it (or with a checkpoint no key signed) to another, and
   the two would compute different states from one close value (P2). What comes back is the bodies matched, or
   undefined when a vote or certificate has none. */
const servedBodies = async (
    S: LedgerState,
    votes: readonly Vote[],
    certificates: readonly VerifiedCertificate[],
    entries: readonly ChainEntry[],
    verify: HsigVerifier,
): Promise<ChainEntry[] | undefined> => {
    const byId = new Map<string, ChainEntry[]>();
    for (const entry of entries) {
        byId.set(entry.id, [...(byId.get(entry.id) ?? []), entry]);
    }
    const all = [...votes, ...certificates.map((certificate) => certificate.vote)];
    const named = new Set(all.map((vote) => vote.entry));
    const matched = new Set<string>();
    const kept = new Set<ChainEntry>();
    for (const vote of all) {
        const key = bodyKey(vote.entry, vote.anchor);
        if (matched.has(key)) {
            continue;
        }
        const signer = vote.anchor === undefined ? undefined : namedKey(S, vote.account, vote.anchor.key, entries, named);
        const found = await bodyFor(vote, byId.get(vote.entry) ?? [], signer, verify);
        if (found === undefined) {
            return undefined;
        }
        matched.add(key);
        kept.add(found);
    }
    return entries.filter((entry) => kept.has(entry));
};

const verifyEvidenceList = async (S: LedgerState, ctx: CloseContext, inputs: Inputs, reveal: Reveal, verify: HsigVerifier): Promise<Verdict<VerifiedReveal["evidence"]>> => {
    const evidence: VerifiedReveal["evidence"][number][] = [];
    for (const item of inputs.evidence) {
        const check = await checkEvidence(item, ctx.ledger, (epoch) => (epoch === ctx.epoch || epoch === ctx.epoch - 1 ? witnessSetOf(S, epoch) : undefined), verify);
        if (!check.ok) {
            return fail(`its evidence does not hold: ${check.reason}`);
        }
        evidence.push(check);
    }
    const hashes = new Set(evidence.map((item) => item.hash));
    return hashes.size === reveal.evidence.length && reveal.evidence.every((hash) => hashes.has(hash)) ? pass(evidence) : fail("its evidence is not what it committed to");
};

// The reveal's own statement: of this close, signed by a witness of the epoch, not dated before the epoch could end.
const verifyStatement = async (S: LedgerState, ctx: CloseContext, inputs: Inputs, verify: HsigVerifier): Promise<Verdict<{ readonly weight: number }>> => {
    const reveal = inputs.reveal.statement;
    if (reveal.kind !== "reveal" || reveal.ledger !== ctx.ledger || reveal.epoch !== ctx.epoch) {
        return fail("it is not a reveal of this close");
    }
    const member = witnessSetOf(S, ctx.epoch)?.members.find((candidate) => candidate.witness === reveal.witness);
    if (member === undefined || !(await verifyWitness(verify, member.key, "ledger.close", reveal, inputs.reveal.sig))) {
        return fail("it is not signed by a witness of the epoch");
    }
    if (!(Date.parse(reveal.at) >= ctx.epochEnd - rulesOf(S).params.clockToleranceMs)) {
        return fail("it is dated before the epoch could end");
    }
    return pass({ weight: member.weight });
};

/* What a reveal's inputs come to, its own statement's signature aside: what a witness runs on the reveal it is about to
   sign, whose `state` this very computation gives. */
export const verifyRevealInputs = async (S: LedgerState, ctx: CloseContext, inputs: Inputs, weight: number, verify: HsigVerifier): Promise<Verdict<VerifiedReveal>> => {
    const reveal = inputs.reveal.statement;
    const key = witnessSetOf(S, ctx.epoch)?.members.find((member) => member.witness === signerOfReveal(reveal))?.key;
    if (reveal.kind !== "reveal" || key === undefined) {
        return fail("it is not a reveal by a witness of the epoch");
    }
    const votes = await verifyBatches(inputs, reveal, key, verify);
    if (!votes.ok) {
        return votes;
    }
    const certificates = await verifyCertificates(S, ctx, inputs, verify);
    if (!certificates.ok) {
        return certificates;
    }
    const entries = await verifyEntries(S, ctx, inputs, verify);
    if (!entries.ok) {
        return entries;
    }
    const bodies = await servedBodies(S, votes.value, certificates.value, entries.value, verify);
    if (bodies === undefined) {
        return fail("it does not serve the body of every entry its votes and certificates name, signed by the checkpoint key each names");
    }
    const evidence = await verifyEvidenceList(S, ctx, inputs, reveal, verify);
    if (!evidence.ok) {
        return evidence;
    }
    const named = new Set([...votes.value.map((vote) => vote.entry), ...certificates.value.map((certificate) => certificate.vote.entry)]);
    return pass({
        witness: reveal.witness,
        weight,
        reveal,
        digest: hashOf(reveal),
        votes: votes.value,
        certificates: certificates.value,
        entries: bodies,
        evidence: evidence.value,
        named,
    });
};

const signerOfReveal = (statement: Inputs["reveal"]["statement"]): string => (statement.kind === "proposal" ? statement.proposer : statement.witness);

// Whether a reveal can be listed, and what its inputs come to.
export const verifyReveal = async (S: LedgerState, ctx: CloseContext, inputs: Inputs, verify: HsigVerifier): Promise<Verdict<VerifiedReveal>> => {
    const statement = await verifyStatement(S, ctx, inputs, verify);
    return statement.ok ? await verifyRevealInputs(S, ctx, inputs, statement.value.weight, verify) : statement;
};
