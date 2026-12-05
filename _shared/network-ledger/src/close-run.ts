import { bodyMatchesAnchor, type ChainEntry } from "./chain.js";
import { type AccountLeaf, accountOf, emptyAccount, type LedgerState, type RulesLeaf } from "./ledger.js";
import type { CloseContext, VerifiedReveal } from "./listing.js";
import { type Leaf, leafKeys } from "./state.js";
import type { Vote, WitnessSet } from "./witness.js";

/* WHAT ONE CLOSE COMPUTATION WORKS FROM AND KEEPS AS IT GOES, shared by its steps (compute.ts, effects.ts, laws.ts,
   weights.ts). `S` is the agreed state the epoch started from, which every judgement reads; `state` is the next one,
   which the steps write. */

// An entry the close applied, in step-3 order; `valid` false for a no-op.
export interface AppliedEntry {
    readonly account: string;
    readonly height: number;
    readonly entry: ChainEntry;
    readonly valid: boolean;
}

export interface Certified {
    readonly vote: Vote;
    readonly signers: Set<string>;
}

export interface Run {
    readonly S: LedgerState;
    readonly state: Map<string, Leaf>;
    readonly ctx: CloseContext;
    readonly rules: RulesLeaf;
    readonly set: WitnessSet;
    readonly listed: readonly VerifiedReveal[];
    // V: every listed vote, by its bytes, and who cast it.
    readonly voters: Map<string, { readonly vote: Vote; readonly voters: Set<string> }>;
    // C: every certified vote, by its bytes, and who signed it.
    readonly certified: Map<string, Certified>;
    readonly bodies: Map<string, ChainEntry[]>;
    readonly applied: AppliedEntry[];
    readonly convicted: Set<string>;
    // Valid attestations applied so far, by verifier: its cap counts them.
    readonly attestations: Map<string, number>;
    // This close's burns, by burn-score leaf key.
    readonly burns: Map<string, bigint>;
    readonly alarms: string[];
    // Accounts whose pending entries this close resolved by a certificate.
    readonly resolved: Set<string>;
    issued: bigint;
    decayed: bigint;
    destroyed: bigint;
}

export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const weightIn = (set: WitnessSet, witnesses: Iterable<string>): number => {
    let total = 0;
    for (const witness of witnesses) {
        total += set.members.find((member) => member.witness === witness)?.weight ?? 0;
    }
    return total;
};

export const accountIn = (state: LedgerState, account: string): AccountLeaf => accountOf(state, account) ?? emptyAccount();
export const putAccount = (run: Run, account: string, leaf: AccountLeaf): void => {
    run.state.set(leafKeys.account(account), leaf);
};

// The body a vote names, as the inputs carry it: same account, id and predecessor, and for a log entry placed in the
// vote's anchor.
export const bodyOf = (run: Run, vote: Vote): ChainEntry | undefined =>
    run.bodies
        .get(vote.entry)
        ?.find((entry) => entry.account === vote.account && entry.record.previous === vote.previous && bodyMatchesAnchor(entry, vote.anchor));
