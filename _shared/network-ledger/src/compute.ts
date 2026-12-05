import { BALANCE_MAX, closeBalance, quorumOf } from "./amounts.js";
import { type ChainEntry, checkpointKeyFor, judgeAtPlace, keyAfter, keyDigest } from "./chain.js";
import { type CloseValue, weightedMedian } from "./close.js";
import { accountIn, type AppliedEntry, bodyOf, byText, putAccount, type Run, weightIn } from "./close-run.js";
import { hashOf, type HsigPublicKey } from "./codec.js";
import { applyEffects } from "./effects.js";
import {
    type AccountLeaf,
    type BurnScoreLeaf,
    checkpointKeyOf,
    countingPersons,
    countsAsOperator,
    countsAsPerson,
    type LedgerState,
    proposalOf,
    rulesOf,
    supplyOf,
    witnessSetOf,
} from "./ledger.js";
import type { CloseContext, VerifiedReveal } from "./listing.js";
import { passLaws } from "./laws.js";
import { debitOf } from "./records.js";
import { type Leaf, leafKeys, stateRoot } from "./state.js";
import { totalOf, type Vote, voteId } from "./witness.js";
import { reweigh } from "./weights.js";

/* THE CLOSE COMPUTATION, steps 2 to 10 (README, The close value): from the agreed state S the epoch started from and the
   verified reveals a close value lists (listing.ts), the next state, and nothing else, deterministic to the byte (P2).
   Effects, laws and weights are their own files; this one follows the chains, credits, holds, decays and totals. */

export type { AppliedEntry } from "./close-run.js";

export interface CloseResult {
    readonly state: Map<string, Leaf>;
    readonly root: string;
    readonly applied: readonly AppliedEntry[];
    // Witnesses convicted by this close: by listed evidence, or by signing two certified children of one entry.
    readonly convicted: readonly string[];
    // What should never happen while the rules hold (two certified children, a negative balance, supply not conserved).
    readonly alarms: readonly string[];
}

// How many pending entries an account leaf lists: the rest still count for `held` and for a late certificate.
export const PENDING_KEPT = 8;

// Step 1's sets: V (every listed vote, grouped by its bytes), C (valid certificates, and votes whose identical copies
// carry a quorum) and the entry bodies.
const collect = (run: Run): void => {
    const quorum = quorumOf(totalOf(run.set));
    const certify = (id: string, vote: Vote, signers: Iterable<string>): void => {
        const known = run.certified.get(id) ?? { vote, signers: new Set<string>() };
        for (const signer of signers) {
            known.signers.add(signer);
        }
        run.certified.set(id, known);
    };
    for (const reveal of run.listed) {
        for (const vote of reveal.votes) {
            const id = voteId(vote);
            const group = run.voters.get(id) ?? { vote, voters: new Set<string>() };
            group.voters.add(reveal.witness);
            run.voters.set(id, group);
        }
        for (const certificate of reveal.certificates) {
            certify(certificate.voteId, certificate.vote, certificate.signers);
        }
        for (const entry of reveal.entries) {
            run.bodies.set(entry.id, [...(run.bodies.get(entry.id) ?? []), entry]);
        }
    }
    for (const [id, group] of run.voters) {
        if (weightIn(run.set, group.voters) >= quorum) {
            certify(id, group.vote, group.voters);
        }
    }
};

interface Head {
    readonly height: number;
    readonly id: string | undefined;
    readonly anchor: AccountLeaf["anchor"];
    // A log account's checkpoint key in force at this head, and the height of the entry that set it (0: genesis).
    readonly checkpointKey: HsigPublicKey | undefined;
    readonly keyHeight: number | undefined;
}
interface Child {
    readonly vote: Vote;
    readonly entry: ChainEntry;
    readonly signers: Set<string>;
}

/* Whether a vote's log entry is signed by the account's checkpoint key at its place (README, Checkpoint keys): the key
   its anchor names, which listing checked the body's checkpoint under, is the key in force there (checkpointKeyFor), so
   a registration's own with none. A vote that fails is dropped: its entry is neither followed nor held, whoever voted.
   A personhood entry has no checkpoint. */
const signedInForce = (vote: Vote, entry: ChainEntry, inForce: HsigPublicKey | undefined): boolean => {
    if (entry.form !== "log") {
        return true;
    }
    const key = checkpointKeyFor(entry, inForce);
    return key !== undefined && vote.anchor?.key === keyDigest(key);
};

// The children of `head` C certifies: of epoch e, and with `late`, of e − 1 (a late certificate, for an account S left
// pending entries for), each signed by the checkpoint key in force at the head. One entry may be certified by several
// votes (anchors differ); its signers are pooled.
const certifiedChildren = (run: Run, account: string, head: Head, late: boolean): Child[] => {
    const children = new Map<string, Child>();
    for (const { vote, signers } of run.certified.values()) {
        const inWindow = vote.epoch === run.ctx.epoch || (late && vote.epoch === run.ctx.epoch - 1);
        const entry = inWindow && vote.account === account && vote.height === head.height + 1 && vote.previous === head.id ? bodyOf(run, vote) : undefined;
        if (entry === undefined || !signedInForce(vote, entry, head.checkpointKey)) {
            continue;
        }
        const known = children.get(entry.id);
        if (known === undefined) {
            children.set(entry.id, { vote, entry, signers: new Set(signers) });
        } else {
            for (const signer of signers) {
                known.signers.add(signer);
            }
            // The vote whose anchor the account keeps is the smallest by id, not the first met: the order certificates
            // are met in is the order a reveal happens to serve them, which its commitment does not fix (P2).
            if (voteId(vote) < voteId(known.vote)) {
                children.set(entry.id, { ...known, vote });
            }
        }
    }
    return [...children.values()].toSorted((a, b) => byText(a.entry.id, b.entry.id));
};

// Two certified children of one entry: a third or more was faulty. The smaller id is applied, and every witness that
// signed both is convicted (README, step 3).
const pickChild = (run: Run, children: readonly Child[]): Child | undefined => {
    for (const [at, first] of children.entries()) {
        for (const second of children.slice(at + 1)) {
            for (const signer of first.signers) {
                if (second.signers.has(signer)) {
                    run.convicted.add(signer);
                }
            }
        }
    }
    if (children.length > 1) {
        run.alarms.push(`two certified children at ${children[0]?.vote.account ?? ""} height ${String(children[0]?.vote.height ?? 0)}`);
    }
    return children[0];
};

// The head after `child`: a valid AuthorizeAction puts its key in force for the entries above it, in this close too.
const advance = (head: Head, child: Child, valid: boolean): Head => {
    const checkpointKey = valid ? keyAfter(child.entry, head.checkpointKey) : head.checkpointKey;
    return {
        height: child.vote.height,
        id: child.entry.id,
        anchor: child.vote.anchor === undefined ? undefined : { size: child.vote.anchor.size, root: child.vote.anchor.root },
        checkpointKey,
        keyHeight: checkpointKey === head.checkpointKey ? head.keyHeight : child.vote.height,
    };
};

const record = (run: Run, applied: AppliedEntry): void => {
    run.applied.push(applied);
    if (applied.valid && applied.entry.record["@type"] === "PersonhoodAttestation") {
        run.attestations.set(applied.account, (run.attestations.get(applied.account) ?? 0) + 1);
    }
};

// Step 2 for one account: a certificate for an entry building on the agreed head of an account S left pending entries
// for is applied, paid from the reserve; the rest of the reserve returns to the balance either way.
interface Resolved {
    readonly head: Head;
    readonly balance: number;
}
const resolvePending = (run: Run, account: string, agreed: AccountLeaf): Resolved => {
    const pinned = checkpointKeyOf(run.S, account);
    const head: Head = { height: agreed.height, id: agreed.head, anchor: agreed.anchor, checkpointKey: pinned?.key, keyHeight: pinned?.height };
    const pick = agreed.pending.length > 0 ? pickChild(run, certifiedChildren(run, account, head, true)) : undefined;
    if (pick === undefined) {
        return { head, balance: release(run, agreed, 0) };
    }
    const debit = debitOf(pick.entry.record);
    const valid = debit <= agreed.held;
    record(run, { account, height: pick.vote.height, entry: pick.entry, valid });
    run.resolved.add(account);
    return { head: advance(head, pick, valid), balance: release(run, agreed, valid ? debit : 0) };
};

/* The reserve back in the balance, less what it paid: in BigInt, since the income of the close that held it may have
   raised the balance to the cap since, and balance + held can then pass 2^53 (where a Number sum rounds, which would
   create or lose shares). Whatever stands above BALANCE_MAX is destroyed, as for a credit. */
const release = (run: Run, agreed: AccountLeaf, paid: number): number => {
    const back = BigInt(agreed.balance) + BigInt(agreed.held) - BigInt(paid);
    const over = back > BigInt(BALANCE_MAX) ? back - BigInt(BALANCE_MAX) : 0n;
    run.destroyed += over;
    return Number(back - over);
};

// Steps 2 and 3 for one account: resolve what S left pending, then follow the chain C certifies for epoch e, debiting in
// chain order; a certified entry not valid at its place is a no-op that still takes its height.
const followAccount = (run: Run, account: string): void => {
    const agreed = accountIn(run.S, account);
    let { head, balance } = resolvePending(run, account, agreed);
    for (let pick = pickChild(run, certifiedChildren(run, account, head, false)); pick !== undefined; pick = pickChild(run, certifiedChildren(run, account, head, false))) {
        const refusal = judgeAtPlace(pick.entry, {
            epoch: run.ctx.epoch,
            state: run.S,
            height: pick.vote.height,
            agreedHeight: agreed.height,
            spendable: balance,
            attestations: run.attestations.get(account) ?? 0,
            checkpointKey: head.checkpointKey,
        });
        if (refusal === undefined) {
            balance -= debitOf(pick.entry.record);
        }
        record(run, { account, height: pick.vote.height, entry: pick.entry, valid: refusal === undefined });
        head = advance(head, pick, refusal === undefined);
    }
    if (balance < 0) {
        run.alarms.push(`negative balance at ${account}`);
    }
    const leaf: AccountLeaf = { ...agreed, height: head.height, balance, held: 0, pending: [], blocked: false };
    if (head.id !== undefined) {
        leaf.head = head.id;
    }
    if (head.anchor !== undefined) {
        leaf.anchor = head.anchor;
    }
    const brought = run.applied.find((applied) => applied.account === account && applied.entry.key !== undefined)?.entry.key;
    if (leaf.key === undefined && brought !== undefined) {
        leaf.key = brought;
    }
    putAccount(run, account, leaf);
    if (head.checkpointKey !== undefined && head.keyHeight !== undefined && head.keyHeight !== checkpointKeyOf(run.S, account)?.height) {
        run.state.set(leafKeys.checkpointKey(account), { kind: "checkpoint-key", key: head.checkpointKey, height: head.keyHeight });
    }
};

// A credit in BigInt: balance + amount may pass 2^53, where a Number sum rounds to even and the cap's excess would then be
// off by one, creating or destroying a share.
const credit = (run: Run, account: string, amount: number): void => {
    const leaf = accountIn(run.state, account);
    const raised = BigInt(leaf.balance) + BigInt(amount);
    const over = raised > BigInt(BALANCE_MAX) ? raised - BigInt(BALANCE_MAX) : 0n;
    run.destroyed += over;
    putAccount(run, account, { ...leaf, balance: Number(raised - over) });
};

const addBurn = (run: Run, key: string, amount: number): void => {
    run.burns.set(key, (run.burns.get(key) ?? 0n) + BigInt(amount));
};

// Every burn score's window keeps the last burnWindowEpochs closes, this one included (README, Weights).
const slideBurnWindows = (run: Run): void => {
    const oldest = run.ctx.epoch - run.rules.params.burnWindowEpochs + 1;
    const keys = new Set(run.burns.keys());
    for (const [key, leaf] of run.state) {
        if (leaf.kind === "burn-score") {
            keys.add(key);
        }
    }
    for (const key of keys) {
        const known = run.state.get(key);
        const leaf: BurnScoreLeaf | undefined = known?.kind === "burn-score" ? known : undefined;
        const added = run.burns.get(key) ?? 0n;
        const window = (leaf?.window ?? []).filter((slot) => slot.epoch >= oldest);
        if (added > 0n) {
            window.push({ epoch: run.ctx.epoch, amount: String(added) });
        }
        const score = window.reduce((sum, slot) => sum + BigInt(slot.amount), 0n);
        const total = BigInt(leaf?.total ?? "0") + added;
        const next: BurnScoreLeaf = { kind: "burn-score", subject: key.startsWith("burn:registry:") ? "registry" : "content", total: String(total), window, score: String(score) };
        if (leaf === undefined || hashOf(leaf) !== hashOf(next)) {
            run.state.set(key, next);
        }
    }
};

// Step 4: credits in ascending (sender, height), the order steps 2 and 3 applied in; burns to their scores, fees and
// burns to `destroyed`.
const credits = (run: Run): void => {
    for (const { entry, valid } of run.applied) {
        if (!valid) {
            continue;
        }
        run.destroyed += BigInt(entry.record.fee ?? 0);
        if (entry.record["@type"] === "MoneyTransfer") {
            credit(run, entry.record.recipient["@id"], entry.record.amount.value);
        } else if (entry.record["@type"] === "BurnAction") {
            run.destroyed += BigInt(entry.record.amount.value);
            addBurn(run, leafKeys.registry(entry.record.registry["@id"]), entry.record.amount.value);
            addBurn(run, leafKeys.content(entry.record.object["@id"]), entry.record.amount.value);
        }
    }
    slideBurnWindows(run);
};

// Step 5 for one account: the entries with a vote in V that build on the new head, are signed by the checkpoint key in
// force there, are valid there and are covered by the balance after credits become pending; held is the largest of their
// debits; two or more block the account for the next epoch. An account S left blocked that this close did not resolve
// holds nothing: honest witnesses voted for none of its entries, and an equivocation is never held twice (its entries
// past PENDING_KEPT are not even listed to drop). A log account with no checkpoint key in force holds nothing either: one
// vote would otherwise hold a registration any faulty witness can make up, and block the account's real one.
const holdAccount = (run: Run, account: string): void => {
    const agreed = accountIn(run.S, account);
    const leaf = accountIn(run.state, account);
    if (agreed.blocked && !run.resolved.has(account)) {
        return;
    }
    const inForce = checkpointKeyOf(run.state, account)?.key;
    const candidates = new Map<string, ChainEntry>();
    for (const { vote } of run.voters.values()) {
        const fresh = vote.account === account && vote.height === leaf.height + 1 && vote.previous === leaf.head && !candidates.has(vote.entry);
        const entry = fresh ? bodyOf(run, vote) : undefined;
        const place = {
            epoch: run.ctx.epoch,
            state: run.S,
            height: vote.height,
            agreedHeight: agreed.height,
            spendable: leaf.balance,
            attestations: run.attestations.get(account) ?? 0,
            checkpointKey: inForce,
        };
        const keyed = entry !== undefined && (entry.form !== "log" || inForce !== undefined) && signedInForce(vote, entry, inForce);
        if (entry !== undefined && keyed && judgeAtPlace(entry, place) === undefined) {
            candidates.set(entry.id, entry);
        }
    }
    if (candidates.size === 0) {
        return;
    }
    const pending = [...candidates.values()].toSorted((a, b) => byText(a.id, b.id)).map((entry) => ({ height: leaf.height + 1, entry: entry.id, debit: debitOf(entry.record) }));
    const held = Math.max(...pending.map((item) => item.debit));
    putAccount(run, account, { ...leaf, balance: leaf.balance - held, held, pending: pending.slice(0, PENDING_KEPT), blocked: pending.length >= 2 });
};

// Step 9: decay every balance, then issue the income of each counting person. Held reserves do not decay.
const issueAndDecay = (run: Run, persons: ReadonlySet<string>): void => {
    const params = run.rules.params;
    for (const [key, leaf] of run.state) {
        if (leaf.kind !== "account") {
            continue;
        }
        const income = persons.has(key.slice("account:".length)) ? params.incomePerEpoch : 0;
        if (leaf.balance === 0 && income === 0) {
            continue;
        }
        const next = closeBalance(leaf.balance, income, params);
        run.decayed += next.decayed;
        run.issued += next.issued;
        run.destroyed += next.destroyed;
        run.state.set(key, { ...leaf, balance: next.balance });
    }
};

const RANK_MAX = 1024;
const rank = (run: Run, subject: "registry" | "content"): void => {
    const prefix = subject === "registry" ? "burn:registry:" : "burn:content:";
    const ranked: { id: string; score: bigint }[] = [];
    for (const [key, leaf] of run.state) {
        if (leaf.kind === "burn-score" && key.startsWith(prefix) && BigInt(leaf.score) > 0n) {
            ranked.push({ id: key.slice(prefix.length), score: BigInt(leaf.score) });
        }
    }
    const top = ranked
        .toSorted((a, b) => (a.score === b.score ? byText(a.id, b.id) : a.score > b.score ? -1 : 1))
        .slice(0, RANK_MAX)
        .map((item) => ({ id: item.id, score: String(item.score) }));
    if (top.length > 0) {
        run.state.set(leafKeys.rank(subject), { kind: "rank", subject, top });
    } else {
        run.state.delete(leafKeys.rank(subject));
    }
};

// Step 10: ranks by burn score, the supply leaf (`persons` counted at e + 1), and the electorate of the proposals this
// close opened.
const finish = (run: Run): void => {
    rank(run, "registry");
    rank(run, "content");
    const persons = countingPersons(run.state, run.ctx.epoch + 1);
    const before = supplyOf(run.S);
    const issued = BigInt(before.issued) + run.issued;
    const decayed = BigInt(before.decayed) + run.decayed;
    const destroyed = BigInt(before.destroyed) + run.destroyed;
    run.state.set(leafKeys.supply(), { kind: "supply", issued: String(issued), decayed: String(decayed), destroyed: String(destroyed), supply: String(issued - decayed - destroyed), persons });
    for (const { entry, valid } of run.applied) {
        const leaf = valid && entry.record["@type"] === "Legislation" ? proposalOf(run.state, entry.id) : undefined;
        if (leaf?.status === "open") {
            run.state.set(leafKeys.proposal(entry.id), { ...leaf, electorate: persons });
        }
    }
};

// P3 on a state a close left: no negative balance or reserve, and every balance and reserve summed is the supply,
// which is issued − decayed − destroyed.
export const conservationAlarms = (state: LedgerState): string[] => {
    const alarms: string[] = [];
    let total = 0n;
    for (const [key, leaf] of state) {
        if (leaf.kind === "account") {
            if (leaf.balance < 0 || leaf.held < 0) {
                alarms.push(`negative balance or reserve at ${key}`);
            }
            total += BigInt(leaf.balance) + BigInt(leaf.held);
        }
    }
    const supply = supplyOf(state);
    if (total !== BigInt(supply.supply) || BigInt(supply.supply) !== BigInt(supply.issued) - BigInt(supply.decayed) - BigInt(supply.destroyed)) {
        alarms.push(`supply ${supply.supply} is not the balances and reserves, ${String(total)}`);
    }
    return alarms;
};

const accountsOf = (run: Run): string[] => {
    const accounts = new Set<string>();
    for (const [key, leaf] of run.S) {
        if (leaf.kind === "account" && leaf.pending.length > 0) {
            accounts.add(key.slice("account:".length));
        }
    }
    for (const { vote } of [...run.certified.values(), ...run.voters.values()]) {
        accounts.add(vote.account);
    }
    return [...accounts].toSorted(byText);
};

// Counting at e in the state after step 6, with the rules in force during e: income and operator eligibility read it.
interface Counting {
    readonly persons: ReadonlySet<string>;
    readonly operators: ReadonlySet<string>;
}
const countingAfterEffects = (run: Run): Counting => {
    const persons = new Set<string>();
    const operators = new Set<string>();
    for (const [key, leaf] of run.state) {
        if (leaf.kind === "account" && leaf.persons.length > 0) {
            const account = key.slice("account:".length);
            if (countsAsPerson(run.state, account, run.ctx.epoch)) {
                persons.add(account);
            }
            if (countsAsOperator(run.state, account, run.ctx.epoch)) {
                operators.add(account);
            }
        }
    }
    return { persons, operators };
};

/* The close of epoch e from S and the verified reveals listed. `singleRoots` holds, for each listed witness, the root a
   value listing its reveal alone gives, which scoring compares its `state` with; left out, no reveal is judged wrong,
   which is how each of those single computations runs (README, Scoring). */
export const computeClose = (S: LedgerState, ctx: CloseContext, listed: readonly VerifiedReveal[], singleRoots?: ReadonlyMap<string, string>): CloseResult => {
    const set = witnessSetOf(S, ctx.epoch);
    if (set === undefined) {
        throw new Error(`the state holds no witness set for epoch ${String(ctx.epoch)}`);
    }
    const run: Run = {
        S,
        state: new Map(S),
        ctx,
        rules: rulesOf(S),
        set,
        listed: listed.toSorted((a, b) => byText(a.witness, b.witness)),
        voters: new Map(),
        certified: new Map(),
        bodies: new Map(),
        applied: [],
        convicted: new Set(),
        attestations: new Map(),
        burns: new Map(),
        alarms: [],
        resolved: new Set(),
        issued: 0n,
        decayed: 0n,
        destroyed: 0n,
    };
    collect(run);
    const accounts = accountsOf(run);
    for (const account of accounts) {
        followAccount(run, account);
    }
    credits(run);
    for (const account of accounts) {
        holdAccount(run, account);
    }
    const passedByFounders = applyEffects(run);
    const { persons, operators } = countingAfterEffects(run);
    passLaws(run, passedByFounders);
    reweigh(run, singleRoots, operators);
    issueAndDecay(run, persons);
    finish(run);
    return { state: run.state, root: stateRoot(run.state), applied: run.applied, convicted: [...run.convicted].toSorted(byText), alarms: [...run.alarms, ...conservationAlarms(run.state)] };
};

// The close value a list of verified reveals makes: the reveals by witness, the state root, the weighted median clock.
export const closeValueOf = (ctx: CloseContext, listed: readonly VerifiedReveal[], root: string): CloseValue => {
    const sorted = listed.toSorted((a, b) => byText(a.witness, b.witness));
    const value: CloseValue = {
        v: 1,
        kind: "close",
        ledger: ctx.ledger,
        epoch: ctx.epoch,
        reveals: sorted.map((reveal) => ({ witness: reveal.witness, digest: reveal.digest })),
        state: root,
        closedAt: weightedMedian(sorted.map((reveal) => ({ at: reveal.reveal.at, weight: reveal.weight }))) ?? new Date(ctx.epochEnd).toISOString(),
    };
    if (ctx.previous !== undefined) {
        value.previous = ctx.previous;
    }
    return value;
};

// Whether the listed reveals together hold a quorum of the epoch's weight, each witness counted once.
export const listsQuorum = (S: LedgerState, epoch: number, witnesses: readonly string[]): boolean => {
    const set = witnessSetOf(S, epoch);
    return set !== undefined && weightIn(set, new Set(witnesses)) >= quorumOf(totalOf(set));
};
