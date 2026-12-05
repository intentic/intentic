import { canonicalBytes, parseRef } from "@intentic/network-protocol";
import type { ChainEntry } from "../chain.js";
import type { AppliedEntry } from "../compute.js";
import type { AccountLeaf, LedgerState } from "../ledger.js";
import type { ConsensusRecord } from "../records.js";
import type { HsigPublicKey, HsigSig } from "../codec.js";
import { countsAsPerson, countsIn, debitOf, hexOfNi, rankOf, type View } from "./shadow-rules.js";

/* WHETHER EACH ENTRY A CLOSE APPLIED WAS VALID WHERE IT STOOD (README, Account chains: its type's rule, its fee, its
   cover), judged by the observer's model in the state the epoch started from, for comparison with what the close made
   of it. An entry the last close held is paid from its reserve and not judged again (step 2). A log account's
   checkpoint key in force is followed along its chain: the state's, then each valid AuthorizeAction's (README,
   Checkpoint keys), which a rotation must change. */

const OPERATOR_DOMAIN = "intentic-ledger/1:operator";

// The observer checks signatures as they arrive at a close, synchronously (the stand-in's check is one SHA-256).
export type SyncVerifier = (domain: string, message: Uint8Array, key: HsigPublicKey, sig: HsigSig) => boolean;

export interface Judging {
    readonly epoch: number;
    readonly S: LedgerState;
    readonly view: View;
    readonly ledger: string;
    readonly verify: SyncVerifier;
}

const accountIn = (S: LedgerState, account: string): AccountLeaf | undefined => {
    const leaf = S.get(`account:${account}`);
    return leaf?.kind === "account" ? leaf : undefined;
};

type Rule<T extends ConsensusRecord["@type"]> = (judging: Judging, record: Extract<ConsensusRecord, { "@type": T }>, entry: ChainEntry, attestations: number) => boolean;

// The checkpoint key (its hsig) in force for each log account so far in the close, by account.
type KeysInForce = Map<string, string | undefined>;
const keyInForce = (S: LedgerState, keys: KeysInForce, account: string): string | undefined => {
    if (keys.has(account)) {
        return keys.get(account);
    }
    const leaf = S.get(`checkpoint-key:${account}`);
    return leaf?.kind === "checkpoint-key" ? leaf.key.hsig : undefined;
};

const ballot: Rule<"VoteAction"> = ({ epoch, view }, record, entry) => {
    const proposal = view.proposals.get(hexOfNi(record.object["@id"]) ?? "");
    return countsAsPerson(view, entry.account, epoch) && proposal?.status === "open" && proposal.opens <= epoch && epoch <= proposal.closes;
};

const attestation: Rule<"PersonhoodAttestation"> = ({ view }, record, entry, attestations) => {
    const verifier = view.rules.verifiers.find((candidate) => candidate.account === entry.account && candidate.ns.includes(record.ns));
    const era = view.rules.eras.find((candidate) => candidate.era === record.era);
    const dated = era !== undefined && record.notBefore <= record.notAfter && record.notBefore >= era.fromEpoch && record.notAfter <= era.toEpoch;
    return verifier !== undefined && record.verifier["@id"] === entry.account && rankOf(record.assurance) <= rankOf(verifier.maxAssurance) && dated && attestations < verifier.capPerEpoch;
};

const revocation: Rule<"PersonhoodRevocation"> = (_judging, record, entry) => {
    const target = parseRef(record.attestation["@id"]);
    const own = parseRef(entry.account);
    return target?.kind === "entry" && own?.kind === "author" && target.address === own.address;
};

// The operator counts in `operator` and signed its consent, `{ v, kind, ledger, witness, witnessKey }`, with its key in S.
const registration: Rule<"RegisterAction"> = ({ epoch, S, view, ledger, verify }, record, entry) => {
    const operator = record.agent["@id"];
    const key = accountIn(S, operator)?.key;
    if (!operator.startsWith("ph:") || !countsIn(view.tags, view.rules, operator, "operator", epoch) || key === undefined) {
        return false;
    }
    const consent = { v: 1, kind: "operator", ledger, witness: entry.account, witnessKey: record.witnessKey };
    return verify(OPERATOR_DOMAIN, canonicalBytes(consent), key, record.operatorSig);
};

const typeRule = (judging: Judging, entry: ChainEntry, attestations: number, inForce: string | undefined): boolean => {
    const { record } = entry;
    const { params, founders } = judging.view.rules;
    switch (record["@type"]) {
        case "MoneyTransfer":
            return params.transfers && record.recipient["@id"] !== entry.account;
        case "BurnAction":
            return record.amount.value >= params.minBurn;
        case "VoteAction":
            return ballot(judging, record, entry, attestations);
        case "Legislation":
            return countsAsPerson(judging.view, entry.account, judging.epoch) || founders.includes(entry.account);
        case "PersonhoodAttestation":
            return attestation(judging, record, entry, attestations);
        case "PersonhoodRevocation":
            return revocation(judging, record, entry, attestations);
        case "RegisterAction":
            return registration(judging, record, entry, attestations);
        case "AuthorizeAction":
            return record.checkpointKey.hsig !== inForce;
    }
};

// The fee an entry owes as the nth past the agreed head this epoch (README, Spam): a verifier's attestations and
// revocations nothing; a counting person, a founder, a listed verifier or an active candidate nothing within the quota.
const feeOwed = ({ epoch, view }: Judging, entry: ChainEntry, nth: number): number => {
    const type = entry.record["@type"];
    const verifier = view.rules.verifiers.some((candidate) => candidate.account === entry.account);
    if (verifier && (type === "PersonhoodAttestation" || type === "PersonhoodRevocation")) {
        return 0;
    }
    const free = verifier || countsAsPerson(view, entry.account, epoch) || view.rules.founders.includes(entry.account) || view.candidates.get(entry.account)?.active === true;
    return free && nth < view.rules.params.freeEntriesPerEpoch ? 0 : view.rules.params.entryFee;
};

// What each applied entry should have been, in order: valid, or a no-op.
export const judgeApplied = (judging: Judging, applied: readonly AppliedEntry[]): boolean[] => {
    const spendable = new Map<string, number>();
    const attestations = new Map<string, number>();
    const keys: KeysInForce = new Map();
    const out: boolean[] = [];
    const settle = (item: AppliedEntry, valid: boolean): void => {
        if (valid && item.entry.record["@type"] === "AuthorizeAction") {
            keys.set(item.account, item.entry.record.checkpointKey.hsig);
        }
        out.push(valid);
    };
    for (const item of applied) {
        const { entry } = item;
        const agreed = accountIn(judging.S, item.account);
        const debit = debitOf(entry.record);
        if (!spendable.has(item.account) && agreed !== undefined && agreed.pending.length > 0) {
            // Step 2: the reserve returns to the balance, and an entry building on the agreed head is paid from it.
            const resolved = item.height === agreed.height + 1 && debit <= agreed.held;
            spendable.set(item.account, agreed.balance + agreed.held - (resolved ? debit : 0));
            if (item.height === agreed.height + 1) {
                settle(item, resolved);
                continue;
            }
        }
        const funds = spendable.get(item.account) ?? agreed?.balance ?? 0;
        const before = attestations.get(item.account) ?? 0;
        const owed = feeOwed(judging, entry, item.height - (agreed?.height ?? 0) - 1);
        const valid = typeRule(judging, entry, before, keyInForce(judging.S, keys, item.account)) && (entry.record.fee ?? 0) >= owed && debit <= funds;
        spendable.set(item.account, funds - (valid ? debit : 0));
        attestations.set(item.account, before + (valid && entry.record["@type"] === "PersonhoodAttestation" ? 1 : 0));
        settle(item, valid);
    }
    return out;
};
