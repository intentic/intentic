import { sha256 } from "@noble/hashes/sha2.js";
import {
    canonicalBytes,
    checkBundle,
    type CheckpointVerifier,
    entryLeaf,
    fromBase64,
    fromHex,
    type Hash,
    isConsensusTier,
    originOf,
    parseCheckpointBody,
    parseRecordKey,
    parseRef,
    targetRkey,
    toHex,
    verifyConsistency,
    verifyInclusion,
} from "@intentic/network-protocol";
import { debitOf,type ConsensusRecord,ConsensusRecordSchema,LOG_TYPES,PERSONHOOD_TYPES } from "./records.js";
import { requiredFee } from "./amounts.js";
import { hashOf, isPersonhood, niDigest, personhoodAccountOf, type HsigPublicKey } from "./codec.js";
import { type EntryProof, unsignedKeyChainEntry } from "./entries.js";
import { accountOf, candidateOf, counts, countsAsPerson, founderOf, type LedgerState, proposalOf, rulesOf, standingOf, verifierOf } from "./ledger.js";
import { assuranceRank, OPERATOR_NS } from "./params.js";
import { checkpointSignedBy, type HsigVerifier, KEY_CHAIN_DOMAIN, OPERATOR_DOMAIN, operatorConsent } from "./signing.js";
import type { Refusal } from "./witness.js";

/* ONE ENTRY OF AN ACCOUNT'S CHAIN, READ AND JUDGED (README, Account chains). Reading checks what the entry is on its own:
   its form, its ledger, that its account kind may write its type at that record key, and every signature and proof
   (async, through the host's verifiers). A log entry's checkpoint is checked twice: under the identity the host pinned
   for the author (local, so a witness's own check), and under the account's checkpoint key in force where the entry
   sits in its chain (the state's, so the close can check it too: checkpointKeyFor). Judging checks it at its place,
   synchronously, against the agreed state the certifying epoch started from: its type's own rule, its fee, and that its
   debit is covered. A witness runs both before voting; the close runs the second on every certified entry, and applies
   one that fails as a no-op. */

export interface ChainEntry {
    readonly id: string;
    readonly account: string;
    readonly form: "log" | "key";
    readonly record: ConsensusRecord;
    readonly proof: EntryProof;
    // A key-chain entry's key, verified to be its account's (the state may not hold it yet).
    readonly key?: HsigPublicKey;
    // A log entry's place and the checkpoint it was shown in.
    readonly position?: { readonly seq: number; readonly size: number; readonly root: string };
    // A RegisterAction's operator consent verified under the operator's key in the state.
    readonly operatorVerified?: boolean;
}

export interface EntryVerifiers {
    readonly verify: HsigVerifier;
    // The host's check of a log author's checkpoint signature, against the identity it pinned for the author.
    readonly checkpoint: CheckpointVerifier;
}

export type EntryRead = { readonly ok: true; readonly entry: ChainEntry } | { readonly ok: false; readonly reason: Refusal };

const TIME_RKEY = /^[2-7a-z]{13}$/u;
const PERSONHOOD_WRITES: ReadonlySet<string> = new Set(PERSONHOOD_TYPES);
const LOG_WRITES: ReadonlySet<string> = new Set(LOG_TYPES);
const refuse = (reason: Refusal): EntryRead => ({ ok: false, reason });
const sameKey = (a: HsigPublicKey, b: HsigPublicKey): boolean => a.hsig === b.hsig;

// The record key a log account writes a consensus-tier record at (records.ts LOG_KEY_RULES), or undefined for a type a log
// account may not write.
export const logKeyOf = (record: ConsensusRecord, ledger: string): string | undefined => {
    switch (record["@type"]) {
        case "PersonhoodAttestation":
            return `${record["@type"]}/${targetRkey(`${record.era}/${record.ns}/${record.tag}`)}`;
        case "PersonhoodRevocation":
            return `${record["@type"]}/${targetRkey(record.attestation["@id"])}`;
        case "RegisterAction":
        case "AuthorizeAction":
            return `${record["@type"]}/${targetRkey(ledger)}`;
        default:
            return undefined;
    }
};

// Whether a RegisterAction carries its operator's consent, under the operator's key in `state`: deterministic (the key is
// the state's, the check hsig/1), so the close runs it on the bodies it reads as a witness did before voting.
export const operatorSigned = async (record: ConsensusRecord, account: string, ledger: string, state: LedgerState, verify: HsigVerifier): Promise<boolean> => {
    if (record["@type"] !== "RegisterAction") {
        return false;
    }
    const key = accountOf(state, record.agent["@id"])?.key;
    return key !== undefined && (await verify(OPERATOR_DOMAIN, canonicalBytes(operatorConsent(ledger, account, record.witnessKey)), key, record.operatorSig));
};

const readKeyEntry = async (proof: Extract<EntryProof, { kind: "key" }>, ledger: string, state: LedgerState, verifiers: EntryVerifiers): Promise<EntryRead> => {
    const entry = proof.key;
    if (entry.record.ledger !== ledger) {
        return refuse("unknown-ledger");
    }
    if (!PERSONHOOD_WRITES.has(entry.record["@type"])) {
        return refuse("not-allowed");
    }
    const held = accountOf(state, entry.account)?.key;
    if (held !== undefined && entry.key !== undefined && !sameKey(held, entry.key)) {
        return refuse("malformed");
    }
    const key = held ?? entry.key;
    if (key === undefined) {
        return refuse("malformed");
    }
    if (held === undefined && personhoodAccountOf(key) !== entry.account) {
        return refuse("signature");
    }
    // The bytes signed are the bytes the id hashes (keyChainEntryId): spelled once.
    const signed = canonicalBytes(unsignedKeyChainEntry(entry));
    if (!(await verifiers.verify(KEY_CHAIN_DOMAIN, signed, key, entry.sig))) {
        return refuse("signature");
    }
    return { ok: true, entry: { id: toHex(sha256(signed)), account: entry.account, form: "key", record: entry.record, proof, key } };
};

const readLogEntry = async (proof: Extract<EntryProof, { kind: "log" }>, ledger: string, state: LedgerState, verifiers: EntryVerifiers): Promise<EntryRead> => {
    const { account, entry, checkpoint, inclusion } = proof.log;
    const ref = parseRef(account);
    if (ref?.kind !== "author" || entry.op !== "put" || entry.record === undefined || !isConsensusTier(entry.record)) {
        return refuse("malformed");
    }
    const parsed = ConsensusRecordSchema.safeParse(entry.record);
    if (!parsed.success) {
        return refuse("malformed");
    }
    const record = parsed.data;
    if (record.ledger !== ledger) {
        return refuse("unknown-ledger");
    }
    if (!LOG_WRITES.has(record["@type"])) {
        return refuse("not-allowed");
    }
    const key = parseRecordKey(entry.key);
    const wanted = logKeyOf(record, ledger);
    if (key?.type !== record["@type"] || (wanted === undefined ? !TIME_RKEY.test(key.rkey) : wanted !== entry.key)) {
        return refuse("not-allowed");
    }
    const bundle = await checkBundle({ address: ref.address, checkpoint, seq: entry.seq, entry, proof: inclusion }, verifiers.checkpoint);
    if (!bundle.ok) {
        return refuse(bundle.reason.includes("signature") || bundle.reason.includes("names another log") ? "signature" : "proof");
    }
    const position = { seq: entry.seq, size: bundle.value.facts.size, root: toHex(bundle.value.facts.root) };
    const operatorVerified = await operatorSigned(record, account, ledger, state, verifiers.verify);
    return { ok: true, entry: { id: toHex(bundle.value.leaf), account, form: "log", record, proof, position, operatorVerified } };
};

// An entry on its own: form, ledger, type for its account kind, record key, signatures and proofs. Keys come from `state`
// (an account's key once the state holds it; a RegisterAction's operator key).
export const readEntry = async (proof: EntryProof, ledger: string, state: LedgerState, verifiers: EntryVerifiers): Promise<EntryRead> =>
    proof.kind === "key" ? await readKeyEntry(proof, ledger, state, verifiers) : await readLogEntry(proof, ledger, state, verifiers);

const hashesOf = (proof: readonly string[]): Hash[] | undefined => {
    const hashes = proof.map((hash) => fromBase64(hash));
    return hashes.every((hash) => hash?.length === 32) ? hashes.filter((hash): hash is Hash => hash !== undefined) : undefined;
};

// Whether a log entry's checkpoint extends the one its account's head was certified at (the state's or the last
// certificate's anchor), by the consistency proof it carries. A key-chain entry, or a log account's first, has none.
export const extendsAnchor = (entry: ChainEntry, anchor: { readonly size: number; readonly root: string } | undefined): boolean => {
    if (entry.proof.kind !== "log" || entry.position === undefined || anchor === undefined) {
        return true;
    }
    const proof = hashesOf(entry.proof.log.consistency);
    const oldRoot = fromHex(anchor.root);
    const newRoot = fromHex(entry.position.root);
    return proof !== undefined && oldRoot !== undefined && newRoot !== undefined && verifyConsistency(anchor.size, entry.position.size, oldRoot, newRoot, proof);
};

export interface Anchor {
    readonly seq: number;
    readonly size: number;
    readonly root: string;
    readonly key: string;
}

/* Whether a body is the one a vote's anchor names: for a log entry, its checkpoint is of the account's own log at the
   anchor's size and root, and its inclusion proof places the entry at the anchor's position in that tree. Whether the
   checkpoint is signed by the key the anchor names is checkpointSignedBy's (async: listing.ts runs it). */
export const bodyMatchesAnchor = (entry: ChainEntry, anchor: Anchor | undefined): boolean => {
    if (entry.proof.kind !== "log") {
        return anchor === undefined;
    }
    if (anchor === undefined) {
        return false;
    }
    const ref = parseRef(entry.account);
    const facts = parseCheckpointBody(entry.proof.log.checkpoint.body);
    const proof = hashesOf(entry.proof.log.inclusion);
    const root = fromHex(anchor.root);
    return (
        ref?.kind === "author" &&
        facts?.origin === originOf(ref.address) &&
        facts.size === anchor.size &&
        toHex(facts.root) === anchor.root &&
        proof !== undefined &&
        root !== undefined &&
        entry.proof.log.entry.seq === anchor.seq &&
        verifyInclusion(anchor.seq, anchor.size, entryLeaf(entry.proof.log.entry), proof, root)
    );
};

/* THE CHECKPOINT KEY AN ENTRY IS CHECKED UNDER (README, Checkpoint keys): the key in force where it sits, which is the
   state's pin for the account replaced by each AuthorizeAction applied before it in the chain; with none in force, an
   AuthorizeAction's own key (a registration proves it holds the key it names); with none, nothing (the account is not
   registered). A personhood entry has none: its key chain signs it. */
export const checkpointKeyFor = (entry: ChainEntry, inForce: HsigPublicKey | undefined): HsigPublicKey | undefined => {
    if (entry.form !== "log") {
        return undefined;
    }
    if (inForce !== undefined) {
        return inForce;
    }
    return entry.record["@type"] === "AuthorizeAction" ? entry.record.checkpointKey : undefined;
};

// The key in force after an entry applied validly: an AuthorizeAction's own, otherwise the one before it.
export const keyAfter = (entry: ChainEntry, inForce: HsigPublicKey | undefined): HsigPublicKey | undefined =>
    entry.record["@type"] === "AuthorizeAction" ? entry.record.checkpointKey : inForce;

// The anchor's key field for a key: what a vote names and the close compares with the key in force.
export const keyDigest = (key: HsigPublicKey): string => hashOf(key);

/* Whether a log entry's checkpoint is signed by the account's checkpoint key at its place, as a witness checks it before
   voting: "unregistered" when no key is in force and the entry is not a registration, "signature" when the key does not
   verify it. The key comes back for the vote's anchor. */
export const checkCheckpointKey = async (
    entry: ChainEntry,
    inForce: HsigPublicKey | undefined,
    verify: HsigVerifier,
): Promise<{ readonly ok: true; readonly key: HsigPublicKey | undefined } | { readonly ok: false; readonly reason: Refusal }> => {
    if (entry.proof.kind !== "log") {
        return { ok: true, key: undefined };
    }
    const key = checkpointKeyFor(entry, inForce);
    if (key === undefined) {
        return { ok: false, reason: "unregistered" };
    }
    return (await checkpointSignedBy(verify, key, entry.proof.log.checkpoint)) ? { ok: true, key } : { ok: false, reason: "signature" };
};

// Where a witness keeps an entry's body: by id and, for a log entry, the anchor of the vote it backs. One log entry may be
// voted for under several anchors (the checkpoints different requests showed it in), each needing a body it matches.
export const bodyKey = (entry: string, anchor: Anchor | undefined): string =>
    anchor === undefined ? entry : `${entry}@${String(anchor.seq)}/${String(anchor.size)}/${anchor.root}/${anchor.key}`;

// A log entry body for the close: its form and record (bodyMatchesAnchor and checkpointSignedBy check its checkpoint
// against a vote's anchor). Undefined for one that does not parse or may not be written where it is.
export const readLogBody = (proof: Extract<EntryProof, { kind: "log" }>, ledger: string): ChainEntry | undefined => {
    const { account, entry } = proof.log;
    if (parseRef(account)?.kind !== "author" || entry.op !== "put" || entry.record === undefined || !isConsensusTier(entry.record)) {
        return undefined;
    }
    const parsed = ConsensusRecordSchema.safeParse(entry.record);
    if (!parsed.success || parsed.data.ledger !== ledger || !LOG_WRITES.has(parsed.data["@type"])) {
        return undefined;
    }
    const key = parseRecordKey(entry.key);
    const wanted = logKeyOf(parsed.data, ledger);
    if (key?.type !== parsed.data["@type"] || (wanted === undefined ? !TIME_RKEY.test(key.rkey) : wanted !== entry.key)) {
        return undefined;
    }
    return { id: toHex(entryLeaf(entry)), account, form: "log", record: parsed.data, proof };
};

// Where an entry sits for judging: the certifying epoch and the agreed state it started from, the entry's height and
// the agreed head's, what the account can spend there, and how many attestations its account had certified before it
// this epoch (a verifier's cap).
export interface Place {
    readonly epoch: number;
    readonly state: LedgerState;
    readonly height: number;
    readonly agreedHeight: number;
    readonly spendable: number;
    readonly attestations: number;
    // A log account's checkpoint key in force before the entry (checkpointKeyFor); undefined before it registers.
    readonly checkpointKey?: HsigPublicKey | undefined;
}

type Rule<T extends ConsensusRecord["@type"]> = (record: Extract<ConsensusRecord, { "@type": T }>, entry: ChainEntry, place: Place) => Refusal | undefined;

const transferRule: Rule<"MoneyTransfer"> = (record, entry, place) => {
    if (!rulesOf(place.state).params.transfers) {
        return "transfers-off";
    }
    return record.recipient["@id"] === entry.account ? "not-allowed" : undefined;
};
const burnRule: Rule<"BurnAction"> = (record, _entry, place) => (record.amount.value < rulesOf(place.state).params.minBurn ? "not-allowed" : undefined);
const ballotRule: Rule<"VoteAction"> = (record, entry, place) => {
    if (!countsAsPerson(place.state, entry.account, place.epoch)) {
        return "not-counting";
    }
    const law = niDigest(record.object["@id"]);
    const proposal = law === undefined ? undefined : proposalOf(place.state, law);
    return proposal?.status === "open" && proposal.opens <= place.epoch && place.epoch <= proposal.closes ? undefined : "proposal-closed";
};
const lawRule: Rule<"Legislation"> = (_record, entry, place) =>
    countsAsPerson(place.state, entry.account, place.epoch) || founderOf(place.state, entry.account) ? undefined : "not-counting";
const attestationRule: Rule<"PersonhoodAttestation"> = (record, entry, place) => {
    const verifier = verifierOf(place.state, entry.account, record.ns);
    const era = rulesOf(place.state).eras.find((candidate) => candidate.era === record.era);
    const withinEra = era !== undefined && record.notBefore <= record.notAfter && record.notBefore >= era.fromEpoch && record.notAfter <= era.toEpoch;
    if (verifier === undefined || record.verifier["@id"] !== entry.account || assuranceRank(record.assurance) > assuranceRank(verifier.maxAssurance) || !withinEra) {
        return "not-allowed";
    }
    return place.attestations >= verifier.capPerEpoch ? "verifier-cap" : undefined;
};
const revocationRule: Rule<"PersonhoodRevocation"> = (record, entry) => {
    const target = parseRef(record.attestation["@id"]);
    const own = parseRef(entry.account);
    return target?.kind === "entry" && own?.kind === "author" && target.address === own.address ? undefined : "not-allowed";
};
const registerRule: Rule<"RegisterAction"> = (record, entry, place) => {
    if (!isPersonhood(record.agent["@id"]) || !counts(place.state, record.agent["@id"], OPERATOR_NS, place.epoch)) {
        return "not-counting";
    }
    return entry.operatorVerified === true ? undefined : "signature";
};

// A rotation names a key other than the one in force; a registration has none to differ from.
const authorizeRule: Rule<"AuthorizeAction"> = (record, _entry, place) =>
    place.checkpointKey !== undefined && sameKey(place.checkpointKey, record.checkpointKey) ? "not-allowed" : undefined;

const typeRule = (entry: ChainEntry, place: Place): Refusal | undefined => {
    const { record } = entry;
    switch (record["@type"]) {
        case "MoneyTransfer":
            return transferRule(record, entry, place);
        case "BurnAction":
            return burnRule(record, entry, place);
        case "VoteAction":
            return ballotRule(record, entry, place);
        case "Legislation":
            return lawRule(record, entry, place);
        case "PersonhoodAttestation":
            return attestationRule(record, entry, place);
        case "PersonhoodRevocation":
            return revocationRule(record, entry, place);
        case "RegisterAction":
            return registerRule(record, entry, place);
        case "AuthorizeAction":
            return authorizeRule(record, entry, place);
    }
};

// The checks of an entry at its place, in the refusal table's order: type rule, fee, cover (README, Account chains 5-6
// and 4). Undefined when it is valid there.
export const judgeAtPlace = (entry: ChainEntry, place: Place): Refusal | undefined => {
    const rule = typeRule(entry, place);
    if (rule !== undefined) {
        return rule;
    }
    const nth = place.height - place.agreedHeight - 1;
    const fee = requiredFee(nth, standingOf(place.state, entry.account, entry.record, place.epoch), rulesOf(place.state).params);
    if ((entry.record.fee ?? 0) < fee) {
        return "fee";
    }
    return debitOf(entry.record) > place.spendable ? "uncovered" : undefined;
};

// Whether a holder key is a candidate's witness key, which an attestation may never name (README, Personhood).
export const isWitnessKey = (state: LedgerState, key: HsigPublicKey): boolean => {
    for (const [stateKey, leaf] of state) {
        if (leaf.kind === "candidate" && stateKey.startsWith("candidate:") && sameKey(leaf.key, key)) {
            return true;
        }
    }
    return false;
};
export { candidateOf };
