import { formatRef, parseRef } from "@intentic/network-protocol";
import type { ChainEntry } from "../chain.js";
import type { AppliedEntry } from "../compute.js";
import type { LedgerState } from "../ledger.js";
import type { Genesis } from "../params.js";
import type { ConsensusRecord } from "../records.js";
import { compareCandidates, compareProposals, compareRules, compareSupply, compareTags, type Said } from "./shadow-compare.js";
import { judgeApplied, type SyncVerifier } from "./shadow-judge.js";
import {
    activationOf,
    applyLaw,
    byText,
    type Candidate,
    contestedOf,
    countingOf,
    countsAsPerson,
    hexOfNi,
    holderOf,
    type Law,
    type Line,
    passes,
    personsAt,
    voterOf,
    type Proposal,
    type Rules,
    type Tag,
    tagKeyOf,
    type View,
} from "./shadow-rules.js";

/* THE OBSERVER'S OWN ACCOUNT OF PERSONHOOD AND GOVERNANCE, worked out from the records each close applied and the README
   alone (shadow-rules.ts), never by the ledger's functions: which applied entries were valid where they stood, who each
   tag counts for and who counts, which laws pass and when each takes effect, the tallies and electorates, the candidates
   registrations make, what a close issues and destroys, the checkpoint key each log account's chain leaves in force.
   After every close the observer holds the agreed state against it (shadow-compare.ts). */

const TAG_LINES_MAX = 8;

// How often the runs reached what these checks are about, so their passing is not for want of trying.
export interface GovernanceReached {
    attestations: number;
    contested: number;
    contestResolved: number;
    contestedQuiet: number;
    revocations: number;
    registrations: number;
    withdrawals: number;
    founderLaws: number;
    proposals: number;
    ballots: number;
    passedByVote: number;
    lawsInEffect: number;
    handovers: number;
    founderLawsAfterHandover: number;
    founderPaidAfterHandover: number;
    refusedAsExpected: number;
}

const GOVERNANCE_COUNTS: readonly (keyof GovernanceReached)[] = [
    "attestations",
    "contested",
    "contestResolved",
    "contestedQuiet",
    "revocations",
    "registrations",
    "withdrawals",
    "founderLaws",
    "proposals",
    "ballots",
    "passedByVote",
    "lawsInEffect",
    "handovers",
    "founderLawsAfterHandover",
    "founderPaidAfterHandover",
    "refusedAsExpected",
];

// Adds one run's counts to a total.
export const addReached = (into: GovernanceReached, from: GovernanceReached): void => {
    for (const name of GOVERNANCE_COUNTS) {
        into[name] += from[name];
    }
};

export const noGovernanceReached = (): GovernanceReached => ({
    attestations: 0,
    contested: 0,
    contestResolved: 0,
    contestedQuiet: 0,
    revocations: 0,
    registrations: 0,
    withdrawals: 0,
    founderLaws: 0,
    proposals: 0,
    ballots: 0,
    passedByVote: 0,
    lawsInEffect: 0,
    handovers: 0,
    founderLawsAfterHandover: 0,
    founderPaidAfterHandover: 0,
    refusedAsExpected: 0,
});

export class Shadow {
    public readonly reached = noGovernanceReached();
    private rules: Rules;
    private readonly tags = new Map<string, Tag>();
    private readonly attestationTag = new Map<string, string>();
    private readonly proposals = new Map<string, Proposal>();
    private readonly candidates = new Map<string, Candidate>();
    private readonly genesisFounders: ReadonlySet<string>;
    // Each log account's checkpoint key (hsig) and the height of the entry that put it: a genesis allocation, then the
    // valid AuthorizeActions in chain order.
    private readonly checkpointKeys = new Map<string, { readonly key: string; readonly height: number }>();

    public constructor(
        genesis: Genesis,
        private readonly ledger: string,
        private readonly verify: SyncVerifier,
    ) {
        this.rules = { params: genesis.params, verifiers: genesis.verifiers, eras: genesis.eras, core: genesis.core, founders: genesis.founders.map((founder) => founder.account), upcoming: [] };
        this.genesisFounders = new Set(genesis.founders.map((founder) => founder.account));
        for (const witness of genesis.witnesses) {
            this.candidates.set(witness.witness, { key: witness.key.hsig, operator: witness.operator, active: true });
        }
        for (const allocation of genesis.allocations) {
            if ("checkpointKey" in allocation) {
                this.checkpointKeys.set(allocation.account, { key: allocation.checkpointKey.hsig, height: 0 });
            }
        }
    }

    // One close: `S` the state it started from, `applied` what it applied, `next` the state it left. Returns what the
    // state got wrong.
    public close(epoch: number, S: LedgerState, applied: readonly AppliedEntry[], next: LedgerState): string[] {
        const problems: string[] = [];
        const say: Said = (text) => {
            problems.push(`close ${String(epoch)}: ${text}`);
        };
        const pre = this.rules;
        const tagsBefore = new Map([...this.tags].map(([key, tag]) => [key, { ...tag }] as const));
        const before: View = { tags: tagsBefore, rules: pre, proposals: new Map(this.proposals), candidates: new Map(this.candidates) };
        const contestedBefore = new Set([...this.tags].filter(([, tag]) => contestedOf(tag.lines)).map(([key]) => key));
        const valid = judgeApplied({ epoch, S, view: before, ledger: this.ledger, verify: this.verify }, applied);
        for (const [at, item] of applied.entries()) {
            if (item.valid !== valid[at]) {
                say(`${item.entry.record["@type"]} ${item.entry.id} of ${item.account} applied as ${item.valid ? "valid" : "a no-op"}, but it is ${valid[at] === true ? "valid" : "invalid"} where it stands`);
            }
        }
        const destroyed = this.effects(epoch, applied, pre);
        const personsNow = personsAt(this.tags, pre, epoch);
        const taking = this.passLaws(epoch, pre, applied);
        const personsNext = personsAt(this.tags, this.rules, epoch + 1);
        for (const { entry, valid: ok } of applied) {
            const opened = ok ? this.proposals.get(entry.id) : undefined;
            if (opened?.status === "open" && opened.opens === epoch + 1) {
                opened.electorate = personsNext.size;
            }
        }
        compareRules(this.rules, next, S, taking, say, this.reached);
        compareTags(this.tags, next, contestedBefore, say, this.reached);
        compareProposals(this.proposals, next, say);
        compareCandidates(this.candidates, next, say);
        this.compareCheckpointKeys(applied, next, say);
        compareSupply({ epoch, S, next, applied, pre, personsNow, personsNext, destroyed, tags: this.tags }, say, this.reached);
        this.checkFounders(epoch, applied, before, next, say);
        return problems;
    }

    // Step 6 in applied order. Returns what the close destroys: fees and burns of the valid entries.
    private effects(epoch: number, applied: readonly AppliedEntry[], pre: Rules): bigint {
        let destroyed = 0n;
        for (const { entry, valid } of applied) {
            if (!valid) {
                continue;
            }
            const { record } = entry;
            destroyed += BigInt(record.fee ?? 0) + BigInt(record["@type"] === "BurnAction" ? record.amount.value : 0);
            switch (record["@type"]) {
                case "PersonhoodAttestation":
                    this.attest(entry, record);
                    break;
                case "PersonhoodRevocation":
                    this.revoke(entry, record);
                    break;
                case "RegisterAction":
                    this.register(entry, record);
                    break;
                case "VoteAction":
                    this.proposals.get(hexOfNi(record.object["@id"]) ?? "")?.ballots.set(voterOf({ tags: this.tags, rules: pre }, entry.account, epoch), record.actionOption);
                    this.reached.ballots += 1;
                    break;
                case "Legislation":
                    this.propose(epoch, entry, record, pre);
                    break;
                default:
                    break;
            }
        }
        return destroyed;
    }

    // A tag's line for the holder (README, Personhood, "The tag leaf"): a no-op for a holder counting in another
    // namespace or holding a candidate's key, and for a ninth holder.
    private attest(entry: ChainEntry, record: Extract<ConsensusRecord, { "@type": "PersonhoodAttestation" }>): void {
        const ref = parseRef(entry.account);
        const holder = holderOf(record.holder);
        const elsewhere = [...this.tags.values()].some((tag) => tag.ns !== record.ns && countingOf(tag.lines) === holder);
        const witnessKey = [...this.candidates.values()].some((candidate) => candidate.key === record.holder.hsig);
        if (entry.proof.kind !== "log" || ref?.kind !== "author" || holder === undefined || elsewhere || witnessKey) {
            return;
        }
        const key = tagKeyOf(record);
        const tag = this.tags.get(key) ?? { era: record.era, ns: record.ns, tag: record.tag, lines: [] };
        const at = tag.lines.findIndex((line) => line.verifier === entry.account && line.account === holder);
        if (at < 0 && tag.lines.length >= TAG_LINES_MAX) {
            return;
        }
        const uri = formatRef({ kind: "entry", address: ref.address, seq: entry.proof.log.entry.seq, leaf: entry.id });
        const line: Line = { account: holder, attestation: uri, verifier: entry.account, assurance: record.assurance, notBefore: record.notBefore, notAfter: record.notAfter };
        const replaced = tag.lines[at];
        if (replaced !== undefined) {
            this.attestationTag.delete(replaced.attestation);
        }
        tag.lines = at < 0 ? [...tag.lines, line] : tag.lines.map((existing, index) => (index === at ? line : existing));
        this.tags.set(key, tag);
        this.attestationTag.set(uri, key);
        this.reached.attestations += 1;
    }

    private revoke(entry: ChainEntry, record: Extract<ConsensusRecord, { "@type": "PersonhoodRevocation" }>): void {
        const uri = record.attestation["@id"];
        const tag = this.tags.get(this.attestationTag.get(uri) ?? "");
        const lines = tag?.lines.filter((line) => !(line.attestation === uri && line.verifier === entry.account));
        if (tag !== undefined && lines !== undefined && lines.length !== tag.lines.length) {
            tag.lines = lines;
            this.attestationTag.delete(uri);
            this.reached.revocations += 1;
        }
    }

    private register(entry: ChainEntry, record: Extract<ConsensusRecord, { "@type": "RegisterAction" }>): void {
        const known = this.candidates.get(entry.account);
        if (record.actionStatus === "ActiveActionStatus") {
            this.candidates.set(entry.account, { key: record.witnessKey.hsig, operator: record.agent["@id"], active: true });
            this.reached.registrations += 1;
        } else if (known !== undefined) {
            this.candidates.set(entry.account, { ...known, active: false });
            this.reached.withdrawals += 1;
        }
    }

    // Each valid AuthorizeAction puts its key in force for its account; no other leaf names a checkpoint key.
    private compareCheckpointKeys(applied: readonly AppliedEntry[], next: LedgerState, say: Said): void {
        for (const { account, height, entry, valid } of applied) {
            if (valid && entry.record["@type"] === "AuthorizeAction") {
                this.checkpointKeys.set(account, { key: entry.record.checkpointKey.hsig, height });
            }
        }
        for (const [account, expected] of this.checkpointKeys) {
            const leaf = next.get(`checkpoint-key:${account}`);
            if (leaf?.kind !== "checkpoint-key" || leaf.key.hsig !== expected.key || leaf.height !== expected.height) {
                say(`the checkpoint key of ${account} is not the one its chain put in force at height ${String(expected.height)}`);
            }
        }
        const named = [...next].filter(([key, leaf]) => leaf.kind === "checkpoint-key" && !this.checkpointKeys.has(key.slice("checkpoint-key:".length)));
        for (const [key] of named) {
            say(`${key} names a key no entry authorized`);
        }
    }

    // A law opens for votingEpochs; a founder's, before a handover takes effect, passes as it is applied.
    private propose(epoch: number, entry: ChainEntry, record: Extract<ConsensusRecord, { "@type": "Legislation" }>, pre: Rules): void {
        const byFounder = pre.founders.includes(entry.account);
        const proposal: Proposal = {
            proposer: entry.account,
            type: record.legislationType,
            changes: record.changes,
            opens: epoch + 1,
            closes: epoch + pre.params.votingEpochs,
            ballots: new Map(),
            electorate: 0,
            status: byFounder ? "passed" : "open",
        };
        this.proposals.set(entry.id, proposal);
        this.reached.founderLaws += byFounder ? 1 : 0;
        this.reached.proposals += byFounder ? 0 : 1;
    }

    // Step 7: the founders' laws and the proposals whose voting ends here that pass join the waiting list by entry id;
    // those taking effect at e + 1 change the rules. Returns them.
    private passLaws(epoch: number, pre: Rules, applied: readonly AppliedEntry[]): Law[] {
        const passed: Law[] = [];
        const lawOf = (law: string, proposal: Proposal): Law => ({ law, type: proposal.type, changes: proposal.changes, activates: activationOf(proposal.type, proposal.changes, epoch, pre.params) });
        for (const { entry, valid } of applied) {
            const proposal = valid ? this.proposals.get(entry.id) : undefined;
            if (proposal?.status === "passed" && proposal.opens === epoch + 1) {
                passed.push(lawOf(entry.id, proposal));
            }
        }
        for (const [law, proposal] of this.proposals) {
            if (proposal.status === "open" && proposal.closes === epoch) {
                proposal.status = passes(proposal, pre.params) ? "passed" : "failed";
                this.reached.passedByVote += proposal.status === "passed" ? 1 : 0;
                if (proposal.status === "passed") {
                    passed.push(lawOf(law, proposal));
                }
            }
        }
        const upcoming = [...pre.upcoming, ...passed.toSorted((a, b) => byText(a.law, b.law))];
        const taking = upcoming.filter((law) => law.activates <= epoch + 1);
        this.rules = taking.reduce(applyLaw, { ...pre, upcoming: upcoming.filter((law) => law.activates > epoch + 1) });
        return taking;
    }

    // The founders' rights end when a handover takes effect: their laws are proposals like anyone's, and their entries
    // pay the fee unless they count otherwise (README, Governance and Spam; P7).
    private checkFounders(epoch: number, applied: readonly AppliedEntry[], before: View, next: LedgerState, say: Said): void {
        const pre = before.rules;
        const handedOver = pre.founders.length === 0 && this.genesisFounders.size > 0;
        if (!handedOver) {
            return;
        }
        const leaf = next.get("rules");
        if (leaf?.kind === "rules" && leaf.founders.length > 0) {
            say("founders are listed after a handover took effect");
        }
        for (const { entry, account, valid } of applied.filter((item) => item.valid && this.genesisFounders.has(item.account))) {
            const proposal = entry.record["@type"] === "Legislation" ? next.get(`proposal:${entry.id}`) : undefined;
            if (proposal?.kind === "proposal" && proposal.status === "passed") {
                say(`founder ${account}'s law ${entry.id} passed on apply after the handover`);
            }
            this.reached.founderLawsAfterHandover += proposal === undefined ? 0 : 1;
            const counted = countsAsPerson(before, account, epoch);
            if (valid && !counted && (entry.record.fee ?? 0) < pre.params.entryFee) {
                say(`founder ${account} wrote ${entry.id} without the fee after the handover`);
            }
            this.reached.founderPaidAfterHandover += counted ? 0 : 1;
        }
    }
}
