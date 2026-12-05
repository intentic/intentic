import type { z } from "zod";
import { capWeights, WEIGHT_TOTAL, type FeeStanding } from "./amounts.js";
import { isPersonhood } from "./codec.js";
import { assuranceRank, ERA_COMMITTEE_MIN, OPERATOR_NS, PERSON_NS, type Genesis, type Params } from "./params.js";
import type { ConsensusRecord } from "./records.js";
import {
    type AccountLeafSchema,
    type AttestationLeafSchema,
    type BurnScoreLeafSchema,
    type CandidateLeafSchema,
    type CheckpointKeyLeafSchema,
    type Leaf,
    leafKeys,
    type ProposalLeafSchema,
    type RankLeafSchema,
    type RulesLeafSchema,
    type SetLeafSchema,
    type SupplyLeafSchema,
    type TagLeafSchema,
} from "./state.js";
import type { WitnessSet } from "./witness.js";

/* THE AGREED STATE AS A NODE READS IT: a map from leaf key to leaf (state.ts names both), read through typed getters, and
   the readings every rule shares: whether an account counts in a namespace at an epoch, what fee standing it has, and
   the genesis state a ledger starts from (README, Genesis). Leaves are never mutated: a write puts a new object. */

export type AccountLeaf = z.infer<typeof AccountLeafSchema>;
export type CheckpointKeyLeaf = z.infer<typeof CheckpointKeyLeafSchema>;
export type BurnScoreLeaf = z.infer<typeof BurnScoreLeafSchema>;
export type RankLeaf = z.infer<typeof RankLeafSchema>;
export type TagLeaf = z.infer<typeof TagLeafSchema>;
export type CandidateLeaf = z.infer<typeof CandidateLeafSchema>;
export type SetLeaf = z.infer<typeof SetLeafSchema>;
export type RulesLeaf = z.infer<typeof RulesLeafSchema>;
export type ProposalLeaf = z.infer<typeof ProposalLeafSchema>;
export type SupplyLeaf = z.infer<typeof SupplyLeafSchema>;
export type AttestationLeaf = z.infer<typeof AttestationLeafSchema>;

export type LedgerState = ReadonlyMap<string, Leaf>;

const leafOf = <K extends Leaf["kind"]>(state: LedgerState, key: string, kind: K): Extract<Leaf, { kind: K }> | undefined => {
    const leaf = state.get(key);
    // SAFETY: Leaf is a union discriminated by `kind`, and this leaf's kind is K.
    return leaf?.kind === kind ? (leaf as Extract<Leaf, { kind: K }>) : undefined;
};

export const accountOf = (state: LedgerState, account: string): AccountLeaf | undefined => leafOf(state, leafKeys.account(account), "account");
export const candidateOf = (state: LedgerState, witness: string): CandidateLeaf | undefined => leafOf(state, leafKeys.candidate(witness), "candidate");
// The key a log account's checkpoints must be signed with at its agreed head, or undefined: not registered.
export const checkpointKeyOf = (state: LedgerState, account: string): CheckpointKeyLeaf | undefined => leafOf(state, leafKeys.checkpointKey(account), "checkpoint-key");
export const tagOf = (state: LedgerState, era: number, ns: string, tag: string): TagLeaf | undefined => leafOf(state, leafKeys.tag(era, ns, tag), "tag");
export const proposalOf = (state: LedgerState, law: string): ProposalLeaf | undefined => leafOf(state, leafKeys.proposal(law), "proposal");
export const burnScoreOf = (state: LedgerState, key: string): BurnScoreLeaf | undefined => leafOf(state, key, "burn-score");
export const attestationOf = (state: LedgerState, entryUri: string): AttestationLeaf | undefined => leafOf(state, leafKeys.attestation(entryUri), "attestation");
export const setLeafOf = (state: LedgerState, epoch: number): SetLeaf | undefined => leafOf(state, leafKeys.set(epoch), "set");
export const rulesOf = (state: LedgerState): RulesLeaf => {
    const rules = leafOf(state, leafKeys.rules(), "rules");
    if (rules === undefined) {
        throw new Error("the state has no rules leaf: it is no ledger state");
    }
    return rules;
};
export const supplyOf = (state: LedgerState): SupplyLeaf => {
    const supply = leafOf(state, leafKeys.supply(), "supply");
    if (supply === undefined) {
        throw new Error("the state has no supply leaf: it is no ledger state");
    }
    return supply;
};
// The witness set of an epoch, as certificates are checked against it.
export const witnessSetOf = (state: LedgerState, epoch: number): WitnessSet | undefined => {
    const leaf = setLeafOf(state, epoch);
    return leaf === undefined ? undefined : { epoch, members: leaf.members };
};

// An account leaf with nothing in it: what the first touch creates (README, Account chains).
export const emptyAccount = (): AccountLeaf => ({ kind: "account", height: 0, balance: 0, held: 0, pending: [], blocked: false, persons: [] });

export const founderOf = (state: LedgerState, account: string): boolean => rulesOf(state).founders.includes(account);
export const verifierOf = (state: LedgerState, account: string, ns?: string) =>
    rulesOf(state).verifiers.find((verifier) => verifier.account === account && (ns === undefined || verifier.ns.includes(ns)));

/* COUNTING (README, Personhood): an account counts in a namespace at epoch t in state X if X has a tag leaf counting for
   it whose era covers t, with at least ERA_COMMITTEE_MIN committee members, and one of its lines for the account whose
   dates cover t and whose verifier X lists for the namespace. */
type Person = AccountLeaf["persons"][number];
// Whether one of an account's tags makes it count at t.
const countsBy = (state: LedgerState, account: string, person: Person, t: number): boolean => {
    const rules = rulesOf(state);
    const era = rules.eras.find((candidate) => candidate.era === person.era);
    if (era === undefined || t < era.fromEpoch || t > era.toEpoch || era.committee.length < ERA_COMMITTEE_MIN) {
        return false;
    }
    const tag = tagOf(state, person.era, person.ns, person.tag);
    if (tag?.counting !== account) {
        return false;
    }
    return tag.holders.some(
        (line) =>
            line.account === account &&
            line.notBefore <= t &&
            t <= line.notAfter &&
            rules.verifiers.some((verifier) => verifier.account === line.verifier && verifier.ns.includes(person.ns)),
    );
};
export const counts = (state: LedgerState, account: string, ns: string, t: number): boolean =>
    accountOf(state, account)?.persons.some((person) => person.ns === ns && countsBy(state, account, person, t)) === true;
export const countsAsPerson = (state: LedgerState, account: string, t: number): boolean => isPersonhood(account) && counts(state, account, PERSON_NS, t);

/* Who a ballot is from: the person, named by the smallest `person` tag its account counts by at t in `state`
   (`tag:<era>/person/<tag>`), or the account itself when it counts by none (a ballot a late certificate resolved after
   its voter stopped counting). Ballots are keyed by it, so a person who moves to a new key (a re-attestation at a
   higher assurance, or a lost key revoked and attested again) replaces its ballot instead of casting a second one. */
export const voterOf = (state: LedgerState, account: string, t: number): string => {
    const tags = (accountOf(state, account)?.persons ?? [])
        .filter((person) => person.ns === PERSON_NS && countsBy(state, account, person, t))
        .map((person) => `tag:${String(person.era)}/${PERSON_NS}/${person.tag}`)
        .toSorted();
    return tags[0] ?? account;
};
export const countsAsOperator = (state: LedgerState, account: string, t: number): boolean => isPersonhood(account) && counts(state, account, OPERATOR_NS, t);

// The accounts that count as persons at t: the electorate and the supply leaf's `persons`.
export const countingPersons = (state: LedgerState, t: number): number => {
    let total = 0;
    for (const [key, leaf] of state) {
        if (leaf.kind === "account" && key.startsWith("account:ph:") && leaf.persons.length > 0 && countsAsPerson(state, key.slice("account:".length), t)) {
            total += 1;
        }
    }
    return total;
};

/* FEE STANDING (README, Spam), judged in the agreed state the certifying epoch started from: a listed verifier's
   attestations and revocations are free; a counting person, a founder before handover, a listed verifier and an active
   candidate have the free quota; everyone else pays from the first entry. */
export const standingOf = (state: LedgerState, account: string, record: ConsensusRecord, epoch: number): FeeStanding => {
    const verifier = verifierOf(state, account);
    if (verifier !== undefined && (record["@type"] === "PersonhoodAttestation" || record["@type"] === "PersonhoodRevocation")) {
        return "verifier-record";
    }
    if (verifier !== undefined || countsAsPerson(state, account, epoch) || founderOf(state, account) || candidateOf(state, account)?.active === true) {
        return "free-eligible";
    }
    return "fee-only";
};

// Which holder a tag counts for: the only account, or the one whose best assurance is strictly above every other's;
// two accounts tied at the top are contested, and the tag counts for neither (README, Personhood).
export const countingHolder = (holders: TagLeaf["holders"]): string | null => {
    const best = new Map<string, number>();
    for (const line of holders) {
        best.set(line.account, Math.max(best.get(line.account) ?? 0, assuranceRank(line.assurance)));
    }
    const ranked = [...best].toSorted((a, b) => b[1] - a[1]);
    const [first, second] = ranked;
    if (first === undefined) {
        return null;
    }
    return second === undefined || first[1] > second[1] ? first[0] : null;
};

// The genesis witnesses' shares: equal raw weight, under the operator cap.
export const genesisSet = (genesis: Genesis, epoch: number): SetLeaf => {
    const weights = capWeights(
        genesis.witnesses.map((entry) => ({ witness: entry.witness, operator: entry.operator, raw: 1n })),
        genesis.params.operatorCapBps,
        WEIGHT_TOTAL,
    );
    const keyOf = new Map(genesis.witnesses.map((entry) => [entry.witness, entry.key]));
    if (weights.length === 0) {
        throw new Error(`genesis has no witness for epoch ${epoch}`);
    }
    return { kind: "set", members: weights.map((entry) => ({ witness: entry.witness, weight: entry.weight, key: keyOf.get(entry.witness) ?? { hsig: "" } })) };
};

// The state epoch 0 starts from (README, Genesis).
export const genesisState = (genesis: Genesis): Map<string, Leaf> => {
    const state = new Map<string, Leaf>();
    const accounts = new Map<string, AccountLeaf>();
    for (const founder of genesis.founders) {
        accounts.set(founder.account, { ...emptyAccount(), key: founder.key });
    }
    let issued = 0n;
    for (const allocation of genesis.allocations) {
        const leaf = accounts.get(allocation.account) ?? emptyAccount();
        accounts.set(allocation.account, { ...leaf, balance: leaf.balance + allocation.amount });
        issued += BigInt(allocation.amount);
        if ("checkpointKey" in allocation) {
            state.set(leafKeys.checkpointKey(allocation.account), { kind: "checkpoint-key", key: allocation.checkpointKey, height: 0 });
        }
    }
    for (const [account, leaf] of accounts) {
        state.set(leafKeys.account(account), leaf);
    }
    const score = Math.floor(genesis.params.scoreMax / 2);
    for (const entry of genesis.witnesses) {
        state.set(leafKeys.candidate(entry.witness), { kind: "candidate", key: entry.key, operator: entry.operator, active: true, score });
    }
    state.set(leafKeys.set(0), genesisSet(genesis, 0));
    state.set(leafKeys.set(1), genesisSet(genesis, 1));
    state.set(leafKeys.rules(), {
        kind: "rules",
        params: genesis.params,
        verifiers: genesis.verifiers,
        eras: genesis.eras,
        core: genesis.core,
        founders: genesis.founders.map((founder) => founder.account),
        upcoming: [],
    });
    state.set(leafKeys.supply(), { kind: "supply", issued: String(issued), decayed: "0", destroyed: "0", supply: String(issued), persons: 0 });
    return state;
};

// When an epoch ends: the previous close's clock plus epochMs, or genesis's start for epoch 0 (README, Epochs).
export const epochEndOf = (startedAt: number, params: Params): number => startedAt + params.epochMs;

// Every balance and reserve summed: what P3 holds equal to the supply.
export const heldAndBalances = (state: LedgerState): bigint => {
    let total = 0n;
    for (const leaf of state.values()) {
        if (leaf.kind === "account") {
            total += BigInt(leaf.balance) + BigInt(leaf.held);
        }
    }
    return total;
};
