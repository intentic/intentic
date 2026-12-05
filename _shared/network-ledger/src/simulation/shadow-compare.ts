import type { AppliedEntry } from "../compute.js";
import type { LedgerState } from "../ledger.js";
import type { GovernanceReached } from "./shadow.js";
import { type Candidate, contestedOf, countingOf, holds, type Law, type Proposal, type Rules, same, type Tag, tallyOf, tagKeyOf } from "./shadow-rules.js";

/* THE AGREED STATE HELD AGAINST THE OBSERVER'S MODEL after a close (shadow.ts): the rules leaf, every tag and the tags each
   account counts by, every proposal, every candidate a registration made, and the supply: P3 summed here, what the close
   issued and destroyed, and the balance of every account the close left alone. */

export type Said = (text: string) => void;
const BALANCE_MAX = 2 ** 53 - 1;

const accountIn = (state: LedgerState, account: string) => {
    const leaf = state.get(`account:${account}`);
    return leaf?.kind === "account" ? leaf : undefined;
};
const lists = (state: LedgerState, account: string, key: string): boolean => accountIn(state, account)?.persons.some((person) => tagKeyOf(person) === key) === true;

// The rules leaf is what the laws passed make it, and each law taking effect here (activates = e + 1) is held after
// this close and was not before it (README, Governance, "Taking effect").
export const compareRules = (expected: Rules, next: LedgerState, S: LedgerState, taking: readonly Law[], say: Said, reached: GovernanceReached): void => {
    const leaf = next.get("rules");
    const earlier = S.get("rules");
    if (leaf?.kind !== "rules" || earlier?.kind !== "rules") {
        say("no rules leaf");
        return;
    }
    const parts = [
        ["params", same(expected.params, leaf.params)],
        ["verifiers", same(expected.verifiers, leaf.verifiers)],
        ["eras", same(expected.eras, leaf.eras)],
        ["core", same(expected.core, leaf.core)],
        ["founders", same([...expected.founders], leaf.founders)],
        ["laws waiting", same(expected.upcoming.map((law) => `${law.law}@${String(law.activates)}`), leaf.upcoming.map((law) => `${law.law}@${String(law.activatesEpoch)}`))],
    ] as const;
    for (const [name, agrees] of parts) {
        if (!agrees) {
            say(`the rules leaf's ${name} are not what the laws passed make them`);
        }
    }
    for (const law of taking) {
        if (!holds(leaf, law)) {
            say(`law ${law.law} (${law.type}) activates at ${String(law.activates)}, but the rules leaf after this close does not hold it`);
        }
        if (holds(earlier, law)) {
            say(`law ${law.law} (${law.type}) activates at ${String(law.activates)}, but the rules leaf before this close already held it`);
        }
        reached.lawsInEffect += 1;
        reached.handovers += law.type === "handover" ? 1 : 0;
    }
};

// Every tag leaf holds the model's lines and counts for the model's holder; a contested tag counts for neither holder,
// and no account lists a tag that does not count for it.
export const compareTags = (tags: ReadonlyMap<string, Tag>, next: LedgerState, contestedBefore: ReadonlySet<string>, say: Said, reached: GovernanceReached): void => {
    for (const [key, tag] of tags) {
        compareTag(key, tag, next, say);
        if (contestedOf(tag.lines)) {
            reached.contested += 1;
        } else if (countingOf(tag.lines) !== null && contestedBefore.has(key)) {
            reached.contestResolved += 1;
        }
    }
    for (const [key, leaf] of next) {
        if (leaf.kind === "tag" && !tags.has(key.slice("tag:".length))) {
            say(`a tag leaf ${key} that no attestation made`);
        }
        const account = key.slice("account:".length);
        for (const person of leaf.kind === "account" ? leaf.persons : []) {
            if (countingOf(tags.get(tagKeyOf(person))?.lines ?? []) !== account) {
                say(`${account} lists tag ${tagKeyOf(person)}, which does not count for it`);
            }
        }
    }
};

const compareTag = (key: string, tag: Tag, next: LedgerState, say: Said): void => {
    const leaf = next.get(`tag:${key}`);
    const counting = countingOf(tag.lines);
    const agrees = leaf?.kind === "tag" ? same(leaf.holders, tag.lines.map((line) => ({ ...line }))) && leaf.counting === counting : tag.lines.length === 0 && leaf === undefined;
    if (!agrees) {
        say(`tag ${key} holds ${JSON.stringify(leaf).slice(0, 300)}, expected ${JSON.stringify(tag.lines.map((line) => line.account))} counting for ${String(counting)}`);
    }
    const listing = new Set(tag.lines.map((line) => line.account).filter((account) => lists(next, account, key)));
    if (contestedOf(tag.lines) && listing.size > 0) {
        say(`contested tag ${key} counts for ${[...listing].join(", ")}`);
    }
    if (counting !== null && !listing.has(counting)) {
        say(`tag ${key} counts for ${counting}, whose account does not list it`);
    }
};

export const compareProposals = (proposals: ReadonlyMap<string, Proposal>, next: LedgerState, say: Said): void => {
    for (const [id, proposal] of proposals) {
        const leaf = next.get(`proposal:${id}`);
        const expected = { proposer: proposal.proposer, legislationType: proposal.type, opens: proposal.opens, closes: proposal.closes, ...tallyOf(proposal), electorate: proposal.electorate, status: proposal.status };
        const held =
            leaf?.kind === "proposal"
                ? { proposer: leaf.proposer, legislationType: leaf.legislationType, opens: leaf.opens, closes: leaf.closes, yes: leaf.yes, no: leaf.no, abstain: leaf.abstain, electorate: leaf.electorate, status: leaf.status }
                : undefined;
        if (held === undefined || !same(expected, held)) {
            say(`proposal ${id} is ${JSON.stringify(held)}, expected ${JSON.stringify(expected)}`);
        }
    }
    for (const [key, leaf] of next) {
        if (leaf.kind === "proposal" && !proposals.has(key.slice("proposal:".length))) {
            say(`a proposal leaf ${key} that no law made`);
        }
    }
};

export const compareCandidates = (candidates: ReadonlyMap<string, Candidate>, next: LedgerState, say: Said): void => {
    for (const [account, candidate] of candidates) {
        const leaf = next.get(`candidate:${account}`);
        if (leaf?.kind !== "candidate" || leaf.key.hsig !== candidate.key || leaf.operator !== candidate.operator || leaf.active !== candidate.active) {
            say(`candidate ${account} is ${leaf?.kind === "candidate" ? `${leaf.operator}, active ${String(leaf.active)}` : "missing"}, expected ${candidate.operator}, active ${String(candidate.active)}`);
        }
    }
};

export interface SupplyCheck {
    readonly epoch: number;
    readonly S: LedgerState;
    readonly next: LedgerState;
    readonly applied: readonly AppliedEntry[];
    readonly pre: Rules;
    // Counting in `person` at e under the rules in force during e (income), and at e + 1 under the rules after (supply).
    readonly personsNow: ReadonlySet<string>;
    readonly personsNext: ReadonlySet<string>;
    readonly destroyed: bigint;
    readonly tags: ReadonlyMap<string, Tag>;
}

// P3 summed here (every balance and reserve, none negative, is issued − decayed − destroyed); the close issued the
// income of each person counting at e and destroyed the valid entries' fees and burns; the supply counts the persons.
export const compareSupply = (check: SupplyCheck, say: Said, reached: GovernanceReached): void => {
    const { epoch, S, next } = check;
    const supply = next.get("supply");
    const earlier = S.get("supply");
    if (supply?.kind !== "supply" || earlier?.kind !== "supply") {
        say("no supply leaf");
        return;
    }
    let total = 0n;
    for (const [key, leaf] of next) {
        if (leaf.kind === "account") {
            total += BigInt(leaf.balance) + BigInt(leaf.held);
            if (leaf.balance < 0 || leaf.held < 0) {
                say(`P3: ${key} holds a negative balance or reserve`);
            }
        }
    }
    if (total !== BigInt(supply.supply) || total !== BigInt(supply.issued) - BigInt(supply.decayed) - BigInt(supply.destroyed)) {
        say(`P3: balances and reserves sum to ${String(total)}, the supply says ${supply.supply} = ${supply.issued} − ${supply.decayed} − ${supply.destroyed}`);
    }
    if (supply.persons !== check.personsNext.size) {
        say(`the supply counts ${String(supply.persons)} persons at ${String(epoch + 1)}, expected ${String(check.personsNext.size)}`);
    }
    const issued = BigInt(supply.issued) - BigInt(earlier.issued);
    if (issued !== BigInt(check.personsNow.size) * BigInt(check.pre.params.incomePerEpoch)) {
        say(`issued ${String(issued)}, expected ${String(check.personsNow.size)} persons × ${String(check.pre.params.incomePerEpoch)}`);
    }
    if (BigInt(supply.destroyed) - BigInt(earlier.destroyed) !== check.destroyed) {
        say(`destroyed ${String(BigInt(supply.destroyed) - BigInt(earlier.destroyed))}, expected ${String(check.destroyed)} in fees and burns`);
    }
    compareQuiet(check, say, reached);
};

// Each account the close left alone (no entry of its own, no transfer to it, nothing held before or after) decays, and
// gains the income only if it counts at e: a contested holder gains nothing from its tag.
const compareQuiet = (check: SupplyCheck, say: Said, reached: GovernanceReached): void => {
    const touched = new Set<string>();
    for (const { entry, account, valid } of check.applied) {
        touched.add(account);
        if (valid && entry.record["@type"] === "MoneyTransfer") {
            touched.add(entry.record.recipient["@id"]);
        }
    }
    const contested = new Set([...check.tags.values()].filter((tag) => contestedOf(tag.lines)).flatMap((tag) => tag.lines.map((line) => line.account)));
    const k = BigInt(check.pre.params.equilibriumEpochs);
    for (const [key, leaf] of check.next) {
        const account = key.slice("account:".length);
        const agreed = accountIn(check.S, account);
        const quiet = leaf.kind === "account" && !touched.has(account) && leaf.held === 0 && (agreed?.held ?? 0) === 0 && (agreed?.pending.length ?? 0) === 0;
        if (!quiet) {
            continue;
        }
        const income = check.personsNow.has(account) ? check.pre.params.incomePerEpoch : 0;
        const expected = Math.min(BALANCE_MAX, Number((BigInt(agreed?.balance ?? 0) * (k - 1n)) / k) + income);
        if (leaf.balance !== expected) {
            say(`${account}, left alone by this close, holds ${String(leaf.balance)}, expected ${String(expected)} (income ${String(income)})`);
        }
        reached.contestedQuiet += contested.has(account) ? 1 : 0;
    }
};
