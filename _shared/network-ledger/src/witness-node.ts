import { toBase64 } from "@intentic/network-protocol";
import { bodyKey, bodyMatchesAnchor, type ChainEntry, checkCheckpointKey, type EntryVerifiers, extendsAnchor, judgeAtPlace, keyAfter, keyDigest, readEntry } from "./chain.js";
import type { Evidence } from "./close.js";
import { hashOf, type HsigPublicKey } from "./codec.js";
import { evidenceEpoch } from "./evidence.js";
import type { EntryProof } from "./entries.js";
import { type AccountLeaf, accountOf, checkpointKeyOf, emptyAccount, type LedgerState, witnessSetOf } from "./ledger.js";
import { debitOf } from "./records.js";
import type { WitnessSigner } from "./signing.js";
import {
    type BatchHeader,
    batchHash,
    batchRoot,
    type Certificate,
    type CertifyRequest,
    type ChainLink,
    checkCertificate,
    inclusionProofs,
    type Refusal,
    type SignedBatch,
    type Vote,
    voteId,
    voteLeaf,
    type VoteSignature,
    type WitnessSet,
} from "./witness.js";

/* AN HONEST WITNESS WHILE AN EPOCH RUNS (README, Certification), as pure decisions over its state:
   - `judge` (witness state, certify request) → a vote, or a refusal with its reason. It changes nothing.
   - `castVote` records a vote `judge` allowed; `sealBatch` and `attachBatch` (or `signBatch` with the host's signing door)
     batch the votes and hand back each one's signature.
   - `lodge` takes certificates, `acceptEquivocation` freezes an account two owner-signed entries at one height prove
     equivocated.
   The state is the witness's alone and the host persists it before answering, so a restart never votes twice. */

export interface KnownHead {
    readonly height: number;
    readonly id: string | undefined;
    readonly anchor: { readonly size: number; readonly root: string } | undefined;
    // Debits of the entries certified this epoch past the agreed head (a resolved pending entry is paid from held).
    readonly spent: number;
    // Attestations certified this epoch past the agreed head: a verifier's cap counts them.
    readonly attestations: number;
    // A log account's checkpoint key in force at this head: the agreed state's pin, then each AuthorizeAction certified.
    readonly checkpointKey: HsigPublicKey | undefined;
}

export interface CastVote {
    readonly vote: Vote;
    readonly entry: ChainEntry;
    signature?: VoteSignature;
}

export interface WitnessState {
    readonly ledger: string;
    readonly self: string;
    readonly epoch: number;
    // The agreed state the epoch started from (the close of e − 1), and the sets it holds.
    readonly agreed: LedgerState;
    readonly set: WitnessSet;
    readonly previousSet: WitnessSet | undefined;
    // Its clock passed the epoch's end: it votes no more (README, Stop the world).
    stopped: boolean;
    readonly votes: Map<string, Map<number, CastVote>>;
    readonly batches: { readonly batch: SignedBatch; readonly votes: readonly Vote[] }[];
    open: Vote[];
    readonly certificates: Map<string, Certificate>;
    // The bodies behind its votes and certificates, by bodyKey.
    readonly entries: Map<string, EntryProof>;
    readonly heads: Map<string, KnownHead>;
    readonly frozen: Set<string>;
    readonly evidence: Map<string, Evidence>;
}

export const newWitnessState = (ledger: string, self: string, epoch: number, agreed: LedgerState): WitnessState => {
    const set = witnessSetOf(agreed, epoch);
    if (set === undefined) {
        throw new Error(`the agreed state holds no set for epoch ${String(epoch)}`);
    }
    return {
        ledger,
        self,
        epoch,
        agreed,
        set,
        previousSet: witnessSetOf(agreed, epoch - 1),
        stopped: false,
        votes: new Map(),
        batches: [],
        open: [],
        certificates: new Map(),
        entries: new Map(),
        heads: new Map(),
        frozen: new Set(),
        evidence: new Map(),
    };
};

const agreedOf = (state: WitnessState, account: string): AccountLeaf => accountOf(state.agreed, account) ?? emptyAccount();

// The head the witness knows for an account: the agreed head, extended by the certificates it holds.
export const knownHead = (state: WitnessState, account: string): KnownHead => {
    const known = state.heads.get(account);
    if (known !== undefined) {
        return known;
    }
    const agreed = agreedOf(state, account);
    return { height: agreed.height, id: agreed.head, anchor: agreed.anchor, spent: 0, attestations: 0, checkpointKey: checkpointKeyOf(state.agreed, account)?.key };
};

export type Judgement =
    | { readonly ok: true; readonly vote: Vote; readonly entry: ChainEntry; readonly links: readonly AcceptedLink[]; readonly again?: CastVote }
    | { readonly ok: false; readonly reason: Refusal; readonly equivocation?: OwnerEquivocationProof };

export interface AcceptedLink {
    readonly certificate: Certificate;
    readonly entry: ChainEntry;
}

export interface OwnerEquivocationProof {
    readonly kind: "owner-equivocation";
    readonly ledger: string;
    readonly account: string;
    readonly first: EntryProof;
    readonly second: EntryProof;
}

const refused = (reason: Refusal, equivocation?: OwnerEquivocationProof): Judgement => (equivocation === undefined ? { ok: false, reason } : { ok: false, reason, equivocation });

// Whether a certificate may extend `head`: of this epoch, or a late one of the epoch before for an account the agreed
// state left pending entries for, building on the agreed head (the lodging window).
const certificateSetFor = (state: WitnessState, certificate: Certificate, head: KnownHead): WitnessSet | undefined => {
    if (certificate.vote.epoch === state.epoch) {
        return state.set;
    }
    const agreed = agreedOf(state, certificate.vote.account);
    const late = certificate.vote.epoch === state.epoch - 1 && agreed.pending.length > 0 && head.height === agreed.height && head.id === agreed.head;
    return late ? state.previousSet : undefined;
};

const extend = (state: WitnessState, head: KnownHead, vote: Vote, entry: ChainEntry): KnownHead => {
    const agreed = agreedOf(state, vote.account);
    const fromHeld = head.height === agreed.height && agreed.pending.length > 0;
    return {
        height: vote.height,
        id: entry.id,
        anchor: vote.anchor === undefined ? head.anchor : { size: vote.anchor.size, root: vote.anchor.root },
        spent: head.spent + (fromHeld ? 0 : debitOf(entry.record)),
        attestations: head.attestations + (entry.record["@type"] === "PersonhoodAttestation" ? 1 : 0),
        checkpointKey: keyAfter(entry, head.checkpointKey),
    };
};

type LinkCheck = { readonly ok: true; readonly head: KnownHead; readonly accepted: AcceptedLink | undefined } | { readonly ok: false; readonly reason: Refusal };

// One certificate with its entry, checked against the head it must extend.
const checkLink = async (state: WitnessState, link: ChainLink, head: KnownHead, verifiers: EntryVerifiers): Promise<LinkCheck> => {
    const read = await readEntry(link.entry, state.ledger, state.agreed, verifiers);
    if (!read.ok) {
        return read;
    }
    const { vote } = link.certificate;
    // The entry must be shown where the certificate's anchor says: it is the body the witness serves behind the
    // certificate, and a reveal whose bodies do not match its certificates cannot be listed.
    if (vote.entry !== read.entry.id || vote.account !== read.entry.account || vote.ledger !== state.ledger || !bodyMatchesAnchor(read.entry, vote.anchor)) {
        return { ok: false, reason: "proof" };
    }
    if (vote.height !== head.height + 1 || vote.previous !== head.id || read.entry.record.previous !== head.id) {
        return { ok: false, reason: "not-head" };
    }
    // Its checkpoint is signed by the key in force at the head it extends, the one its certificate names: what the close
    // will check it under.
    const keyed = await checkCheckpointKey(read.entry, head.checkpointKey, verifiers.verify);
    if (!keyed.ok) {
        return keyed;
    }
    if (vote.anchor !== undefined && keyed.key !== undefined && vote.anchor.key !== keyDigest(keyed.key)) {
        return { ok: false, reason: "signature" };
    }
    const set = certificateSetFor(state, link.certificate, head);
    if (set === undefined) {
        return { ok: false, reason: "wrong-epoch" };
    }
    if (!(await checkCertificate(link.certificate, set, verifiers.verify)).ok) {
        return { ok: false, reason: "proof" };
    }
    return { ok: true, head: extend(state, head, vote, read.entry), accepted: { certificate: link.certificate, entry: read.entry } };
};

// The chain links of a request, in order, from the head the witness knows; links it already holds are passed over.
const followLinks = async (state: WitnessState, account: string, links: readonly ChainLink[], verifiers: EntryVerifiers): Promise<LinkCheck & { readonly links?: AcceptedLink[] }> => {
    let head = knownHead(state, account);
    const accepted: AcceptedLink[] = [];
    for (const link of links) {
        if (link.certificate.vote.account !== account || link.certificate.vote.height <= head.height) {
            continue;
        }
        const check = await checkLink(state, link, head, verifiers);
        if (!check.ok) {
            return check;
        }
        head = check.head;
        if (check.accepted !== undefined) {
            accepted.push(check.accepted);
        }
    }
    return { ok: true, head, accepted: undefined, links: accepted };
};

const voteFor = (state: WitnessState, entry: ChainEntry, head: KnownHead, key: HsigPublicKey | undefined): Vote => {
    const vote: Vote = { v: 1, kind: "vote", ledger: state.ledger, epoch: state.epoch, account: entry.account, height: head.height + 1, entry: entry.id };
    if (head.id !== undefined) {
        vote.previous = head.id;
    }
    if (entry.position !== undefined && key !== undefined) {
        vote.anchor = { seq: entry.position.seq, size: entry.position.size, root: entry.position.root, key: keyDigest(key) };
    }
    return vote;
};

// Vote checks 1 to 3: membership, epoch, clock, ledger, the entry on its own, the account not blocked or frozen.
const precheck = async (state: WitnessState, request: CertifyRequest, verifiers: EntryVerifiers): Promise<{ readonly ok: true; readonly entry: ChainEntry } | { readonly ok: false; readonly reason: Refusal }> => {
    if (request.ledger !== state.ledger) {
        return { ok: false, reason: "unknown-ledger" };
    }
    if (!state.set.members.some((member) => member.witness === state.self)) {
        return { ok: false, reason: "not-a-witness" };
    }
    if (request.epoch !== state.epoch) {
        return { ok: false, reason: "wrong-epoch" };
    }
    if (state.stopped) {
        return { ok: false, reason: "closing" };
    }
    const read = await readEntry(request.entry, state.ledger, state.agreed, verifiers);
    if (!read.ok) {
        return read;
    }
    if (agreedOf(state, read.entry.account).blocked) {
        return { ok: false, reason: "pending" };
    }
    return state.frozen.has(read.entry.account) ? { ok: false, reason: "frozen" } : read;
};

/* What an honest witness answers a certify request (README, What an honest witness votes for): a vote it may cast, or
   the first check that fails. Changes nothing: `castVote` records what it allows. */
export const judge = async (state: WitnessState, request: CertifyRequest, verifiers: EntryVerifiers): Promise<Judgement> => {
    const pre = await precheck(state, request, verifiers);
    if (!pre.ok) {
        return refused(pre.reason);
    }
    const { entry } = pre;
    const followed = await followLinks(state, entry.account, request.chain, verifiers);
    if (!followed.ok) {
        return refused(followed.reason);
    }
    const head = followed.head;
    if (entry.record.previous !== head.id) {
        return refused("not-head");
    }
    const height = head.height + 1;
    const cast = state.votes.get(entry.account)?.get(height);
    if (cast?.entry.id === entry.id) {
        return { ok: true, vote: cast.vote, entry, links: followed.links ?? [], again: cast };
    }
    // A log entry's checkpoint is signed by the account's checkpoint key in force at this head (README, Checkpoint keys),
    // which the close checks too; an account with none takes only its registration.
    const keyed = await checkCheckpointKey(entry, head.checkpointKey, verifiers.verify);
    if (!keyed.ok) {
        return refused(keyed.reason);
    }
    const agreed = agreedOf(state, entry.account);
    const atAgreedHead = head.height === agreed.height && head.id === agreed.head;
    const pendingHere = atAgreedHead ? agreed.pending : [];
    if (pendingHere.length > 1 || (pendingHere.length === 1 && pendingHere[0]?.entry !== entry.id)) {
        return refused("pending");
    }
    const spendable = pendingHere.length === 1 ? agreed.held : agreed.balance - head.spent;
    const refusal = judgeAtPlace(entry, { epoch: state.epoch, state: state.agreed, height, agreedHeight: agreed.height, spendable, attestations: head.attestations, checkpointKey: head.checkpointKey });
    if (refusal !== undefined) {
        return refused(refusal);
    }
    if (!extendsAnchor(entry, head.anchor)) {
        return refused("proof");
    }
    if (cast !== undefined) {
        return refused("conflict", { kind: "owner-equivocation", ledger: state.ledger, account: entry.account, first: cast.entry.proof, second: entry.proof });
    }
    return { ok: true, vote: voteFor(state, entry, head, keyed.key), entry, links: followed.links ?? [] };
};

const holdLink = (state: WitnessState, link: AcceptedLink): void => {
    state.certificates.set(voteId(link.certificate.vote), link.certificate);
    state.entries.set(bodyKey(link.entry.id, link.certificate.vote.anchor), link.entry.proof);
    const head = knownHead(state, link.entry.account);
    if (link.certificate.vote.height === head.height + 1 && link.certificate.vote.previous === head.id) {
        state.heads.set(link.entry.account, extend(state, head, link.certificate.vote, link.entry));
    }
};

/* Records what `judge` allowed: the chain links as held certificates, the vote into the open batch. A vote already cast
   comes back as it was, signature and all. `judge` is async (it verifies signatures), so a host that judges requests
   concurrently can get two judgements for one height before casting either: this check and the write are one
   synchronous step, and a judgement the state has moved past (another vote at its height, a head that moved, the
   account frozen or the epoch stopped) is refused with undefined, to be judged again. Without it two concurrent requests
   for different entries at one height would both be voted for, which is the one thing an honest witness never does. */
export const castVote = (state: WitnessState, judgement: Extract<Judgement, { ok: true }>): CastVote | undefined => {
    if (judgement.again !== undefined) {
        return judgement.again;
    }
    const { vote } = judgement;
    const byHeight = state.votes.get(vote.account) ?? new Map<number, CastVote>();
    const earlier = byHeight.get(vote.height);
    if (earlier !== undefined) {
        return earlier.entry.id === judgement.entry.id ? earlier : undefined;
    }
    if (state.stopped || state.frozen.has(vote.account)) {
        return undefined;
    }
    for (const link of judgement.links) {
        holdLink(state, link);
    }
    const head = knownHead(state, vote.account);
    if (head.height + 1 !== vote.height || head.id !== vote.previous) {
        return undefined;
    }
    const cast: CastVote = { vote, entry: judgement.entry };
    byHeight.set(judgement.vote.height, cast);
    state.votes.set(judgement.vote.account, byHeight);
    state.entries.set(bodyKey(judgement.entry.id, vote.anchor), judgement.entry.proof);
    state.open.push(judgement.vote);
    return cast;
};

// The header of the next batch over the open votes (at most `max`), or undefined when none waits.
export const sealBatch = (state: WitnessState, max: number): BatchHeader | undefined => {
    const votes = state.open.slice(0, max);
    if (votes.length === 0) {
        return undefined;
    }
    const last = state.batches.at(-1);
    const header: BatchHeader = { v: 1, kind: "batch", ledger: state.ledger, epoch: state.epoch, witness: state.self, number: state.batches.length, count: votes.length, root: batchRoot(votes) };
    if (last !== undefined) {
        header.previous = batchHash(last.batch.header);
    }
    return header;
};

/* The signed header joins the batch chain; each vote it covers gets its signature: the header and its inclusion proof.
   A header that is not the next of the chain over the votes now open (two seals overlapping in a host, each signing the
   same number) is not attached and hands out nothing: attaching it would break the chain the reveal commits to, and
   handing out its votes would put two different batches of one number into the world, which is double-batch. */
export const attachBatch = (state: WitnessState, header: BatchHeader, sig: SignedBatch["sig"]): { readonly vote: Vote; readonly signature: VoteSignature }[] => {
    const votes = state.open.slice(0, header.count);
    const last = state.batches.at(-1);
    const next =
        header.ledger === state.ledger &&
        header.epoch === state.epoch &&
        header.witness === state.self &&
        header.number === state.batches.length &&
        header.previous === (last === undefined ? undefined : batchHash(last.batch.header)) &&
        votes.length === header.count &&
        header.root === batchRoot(votes);
    if (!next) {
        return [];
    }
    state.open = state.open.slice(header.count);
    state.batches.push({ batch: { header, sig }, votes });
    const { proofs } = inclusionProofs(votes.map((vote) => voteLeaf(vote)));
    return votes.map((vote, index) => {
        const signature: VoteSignature = { witness: state.self, batch: header, sig, index, proof: (proofs[index] ?? []).map((hash) => toBase64(hash)) };
        const cast = state.votes.get(vote.account)?.get(vote.height);
        if (cast !== undefined && cast.vote.entry === vote.entry) {
            cast.signature = signature;
        }
        return { vote, signature };
    });
};

// Seals and signs the open votes through the host's signing door.
export const signBatch = async (state: WitnessState, signer: WitnessSigner, max: number): Promise<{ readonly vote: Vote; readonly signature: VoteSignature }[]> => {
    const header = sealBatch(state, max);
    return header === undefined ? [] : attachBatch(state, header, await signer("ledger.batch", header));
};

export interface LodgeResult {
    readonly accepted: string[];
    readonly refused: { readonly entry: string; readonly reason: Refusal }[];
    readonly equivocations: OwnerEquivocationProof[];
}

// Certificates handed to the witness (POST lodge): each checked against the head it extends, held, and the head moved
// on. A certificate for an entry other than the one the witness voted for at that height shows the owner equivocated:
// the account is frozen for the rest of the epoch.
export const lodge = async (state: WitnessState, links: readonly ChainLink[], verifiers: EntryVerifiers): Promise<LodgeResult> => {
    const result: LodgeResult = { accepted: [], refused: [], equivocations: [] };
    for (const link of links) {
        const id = link.certificate.vote.entry;
        if (state.certificates.has(voteId(link.certificate.vote))) {
            result.accepted.push(id);
            continue;
        }
        const head = knownHead(state, link.certificate.vote.account);
        const check = await checkLink(state, link, head, verifiers);
        if (!check.ok || check.accepted === undefined) {
            result.refused.push({ entry: id, reason: check.ok ? "not-head" : check.reason });
            continue;
        }
        holdLink(state, check.accepted);
        result.accepted.push(id);
        const mine = state.votes.get(link.certificate.vote.account)?.get(link.certificate.vote.height);
        if (mine !== undefined && mine.entry.id !== id) {
            state.frozen.add(link.certificate.vote.account);
            result.equivocations.push({ kind: "owner-equivocation", ledger: state.ledger, account: link.certificate.vote.account, first: mine.entry.proof, second: link.entry });
        }
    }
    return result;
};

// Two owner-signed entries of one account building on one entry: the witness freezes the account for the epoch.
export const acceptEquivocation = async (state: WitnessState, proof: OwnerEquivocationProof, verifiers: EntryVerifiers): Promise<boolean> => {
    const first = await readEntry(proof.first, state.ledger, state.agreed, verifiers);
    const second = await readEntry(proof.second, state.ledger, state.agreed, verifiers);
    const holds =
        first.ok && second.ok && first.entry.account === proof.account && second.entry.account === proof.account && first.entry.id !== second.entry.id && first.entry.record.previous === second.entry.record.previous;
    if (holds) {
        state.frozen.add(proof.account);
    }
    return holds;
};

// The most evidence one reveal lists (RevealSchema `evidence`).
export const EVIDENCE_PER_REVEAL = 16;

/* Evidence the witness serves behind its next reveal: only what the close of its epoch takes (about that epoch or the
   one before, whose sets it holds), and at most EVIDENCE_PER_REVEAL. An item about an older epoch would make its own
   reveal unlistable, every close refusing inputs whose evidence does not hold. True when it was kept. */
export const keepEvidence = (state: WitnessState, item: Evidence): boolean => {
    const epoch = evidenceEpoch(item);
    const id = hashOf(item);
    if ((epoch !== state.epoch && epoch !== state.epoch - 1) || (!state.evidence.has(id) && state.evidence.size >= EVIDENCE_PER_REVEAL)) {
        return false;
    }
    state.evidence.set(id, item);
    return true;
};
