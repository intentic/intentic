import { quorumOf } from "../amounts.js";
import { type CloseCertificate, closeValueId, type Evidence, type SignedClose } from "../close.js";
import type { CloseResult } from "../compute.js";
import { checkEvidence, doubleVote } from "../evidence.js";
import { accountOf, genesisSet, type LedgerState, rulesOf, witnessSetOf } from "../ledger.js";
import type { Genesis } from "../params.js";
import { leafKeys, stateRoot } from "../state.js";
import { type Certificate, totalOf, type Vote, type VoteSignature, type WitnessSet } from "../witness.js";
import { type GovernanceReached, Shadow } from "./shadow.js";
import type { SyncVerifier } from "./shadow-judge.js";

/* THE SIMULATION'S GLOBAL VIEW: every vote any witness signed, every precommit, every close an honest witness decided
   and the state it computed, every certificate an owner assembled. A node never reads it except an owner's client for
   the latest agreed state (a light client in life). From it the properties are checked:
   P1a no two conflicting entries are quorum-signed, in one epoch or across the lodging window, and no certified entry
       is contradicted by the agreed chain;
   P1b every quorum of precommits for an epoch, and every decision, names one close value;
   P2  every honest replica computes the same root for an epoch, and the root of the state it holds is that root;
   P3  no close raises an alarm, every balance and reserve is non-negative and they sum to the supply (summed here);
   P4  each account's applied entries form one chain, each extending the one before, none applied twice;
   and, after every close, against its own account of personhood and governance (shadow.ts): every applied entry was
   valid where it stood, or a no-op where it was not; tags count for whom the attestations say, a contested tag for
   neither; laws take effect exactly when the README says; the founders' rights end at handover; the close issues each
   counting person's income and destroys what fees and burns say;
   and that nothing certified and lodged is lost (a log account's registration aside, which no close holds: its owner
   asks again), that no honest witness is convicted, that the ledger decides every close it should, and that it decides
   nothing and certifies nothing while a third or more of the weight is down (P8); and that no entry a Byzantine witness
   forged for a log account is ever voted for by an honest witness, applied or held (README, Checkpoint keys). */

export interface Decision {
    readonly witness: string;
    readonly epoch: number;
    readonly id: string;
    readonly root: string;
    readonly at: number;
}

interface Signed {
    readonly vote: Vote;
    readonly signers: Map<string, VoteSignature>;
}

interface Closed {
    readonly id: string;
    readonly certificate: CloseCertificate;
    readonly result: CloseResult;
    readonly at: number;
}

interface Placed {
    readonly id: string;
    readonly epoch: number;
}

export interface Assembled {
    readonly owner: string;
    readonly certificate: Certificate;
    readonly at: number;
}

export interface Latest {
    readonly epoch: number;
    readonly state: LedgerState;
    readonly set: WitnessSet | undefined;
    // When the epoch is due to end.
    readonly epochEnd: number;
}

export interface ConflictReport {
    readonly evidence: Evidence[];
    readonly signers: string[];
}

// How often a run reached the states worth reaching, so its passing is not for want of trying.
export interface Reached {
    pending: number;
    blocked: number;
    resolvedLate: number;
    noops: number;
    convicted: number;
    laterRounds: number;
    setChanged: number;
    // Entries Byzantine witnesses forged for log accounts; checkpoint keys registered and rotated by a close.
    forged: number;
    registered: number;
    rotated: number;
}

export interface Outage {
    readonly from: number;
    readonly to: number;
}

export class Observer {
    public readonly violations: string[] = [];
    public readonly decisions: Decision[] = [];
    public readonly assembled: Assembled[] = [];
    // Witnesses each close convicted, by epoch.
    public readonly convicted = new Map<number, readonly string[]>();
    public readonly reached: Reached = { pending: 0, blocked: 0, resolvedLate: 0, noops: 0, convicted: 0, laterRounds: 0, setChanged: 0, forged: 0, registered: 0, rotated: 0 };
    private readonly shadow: Shadow;
    private readonly votes = new Map<string, Map<string, Signed>>();
    private readonly precommits = new Map<string, Map<string, Set<string>>>();
    private readonly closed = new Map<number, Closed>();
    private readonly sets = new Map<number, WitnessSet>();
    private readonly chains = new Map<string, Placed[]>();
    private readonly applied = new Set<string>();
    private readonly forged = new Set<string>();
    private latestState: LedgerState;
    private latestEnd: number;

    public constructor(
        genesis: Genesis,
        private readonly genesisState: LedgerState,
        private readonly byzantine: ReadonlySet<string>,
        ledger: string,
        verify: SyncVerifier,
    ) {
        this.shadow = new Shadow(genesis, ledger, verify);
        this.sets.set(0, { epoch: 0, members: genesisSet(genesis, 0).members });
        this.sets.set(1, { epoch: 1, members: genesisSet(genesis, 1).members });
        this.latestState = genesisState;
        this.latestEnd = Date.parse(genesis.startsAt) + rulesOf(genesisState).params.epochMs;
    }

    // How often the runs reached the personhood and governance states the per-close checks are about.
    public get governance(): GovernanceReached {
        return this.shadow.reached;
    }

    private violate(text: string): void {
        if (this.violations.length < 50) {
            this.violations.push(text);
        }
    }

    public setOf(epoch: number): WitnessSet | undefined {
        return this.sets.get(epoch);
    }

    // What an owner's client knows: the epoch now running and the state it started from.
    public latest(): Latest {
        const epoch = this.closed.size;
        return { epoch, state: this.latestState, set: this.sets.get(epoch), epochEnd: this.latestEnd };
    }

    // The first close decided for an epoch, and the state it left.
    public closeOf(epoch: number): { readonly certificate: CloseCertificate; readonly state: LedgerState } | undefined {
        const closed = this.closed.get(epoch);
        return closed === undefined ? undefined : { certificate: closed.certificate, state: closed.result.state };
    }

    public lastClosed(): number {
        return this.closed.size - 1;
    }

    // An entry a Byzantine witness made up for a log account, its checkpoint signed by a key not the account's.
    public noteForged(entry: string): void {
        this.forged.add(entry);
        this.reached.forged += 1;
    }

    public recordVotes(signed: readonly { readonly vote: Vote; readonly signature: VoteSignature }[]): void {
        for (const { vote, signature } of signed) {
            if (this.forged.has(vote.entry) && !this.byzantine.has(signature.witness)) {
                this.violate(`forgery: honest witness ${signature.witness} voted for the forged entry ${vote.entry}`);
            }
            const slot = `${String(vote.epoch)}|${vote.account}|${String(vote.height)}`;
            const entries = this.votes.get(slot) ?? new Map<string, Signed>();
            const known = entries.get(vote.entry) ?? { vote, signers: new Map<string, VoteSignature>() };
            known.signers.set(signature.witness, signature);
            entries.set(vote.entry, known);
            this.votes.set(slot, entries);
        }
    }

    public recordStatement(signed: SignedClose): void {
        const said = signed.statement;
        if (said.kind !== "precommit" || said.value === null) {
            return;
        }
        const key = `${String(said.epoch)}:${String(said.round)}`;
        const values = this.precommits.get(key) ?? new Map<string, Set<string>>();
        const witnesses = values.get(said.value) ?? new Set<string>();
        witnesses.add(said.witness);
        values.set(said.value, witnesses);
        this.precommits.set(key, values);
    }

    public recordCertificate(owner: string, certificate: Certificate, at: number): void {
        this.assembled.push({ owner, certificate, at });
    }

    // An honest witness decided a close and computed `result` from it.
    public recordDecision(witness: string, certificate: CloseCertificate, result: CloseResult, at: number): void {
        const { epoch } = certificate.value;
        const id = closeValueId(certificate.value);
        this.decisions.push({ witness, epoch, id, root: result.root, at });
        if (result.root !== certificate.value.state || stateRoot(result.state) !== result.root) {
            this.violate(`P2: ${witness} holds a state for epoch ${String(epoch)} whose root is not the close's`);
        }
        const first = this.closed.get(epoch);
        if (first !== undefined) {
            if (first.id !== id) {
                this.violate(`P1b: two closes of epoch ${String(epoch)} decided, by ${witness} and before`);
            }
            if (first.result.root !== result.root) {
                this.violate(`P2: ${witness} computed root ${result.root} for epoch ${String(epoch)}, another ${first.result.root}`);
            }
            return;
        }
        this.closed.set(epoch, { id, certificate, result, at });
        this.reached.laterRounds += certificate.round > 0 ? 1 : 0;
        this.firstClose(epoch, result);
        this.latestEnd = Date.parse(certificate.value.closedAt) + rulesOf(result.state).params.epochMs;
    }

    private firstClose(epoch: number, result: CloseResult): void {
        for (const alarm of result.alarms) {
            this.violate(`close ${String(epoch)} alarm: ${alarm}`);
        }
        for (const problem of this.shadow.close(epoch, this.latestState, result.applied, result.state)) {
            this.violate(problem);
        }
        this.checkForgeries(epoch, result);
        for (const applied of result.applied) {
            const chain = this.chains.get(applied.account) ?? [];
            if (this.applied.has(applied.entry.id)) {
                this.violate(`P4: entry ${applied.entry.id} applied twice`);
            }
            if (applied.height !== chain.length + 1 || applied.entry.record.previous !== chain.at(-1)?.id) {
                this.violate(
                    `P4: close ${String(epoch)} applied ${applied.entry.id} at height ${String(applied.height)}, not on the history of ${applied.account}`,
                );
            }
            this.applied.add(applied.entry.id);
            chain.push({ id: applied.entry.id, epoch });
            this.chains.set(applied.account, chain);
        }
        for (const [account, chain] of this.chains) {
            const leaf = accountOf(result.state, account);
            if (leaf?.head !== chain.at(-1)?.id || leaf?.height !== chain.length) {
                this.violate(`P4: the head of ${account} after close ${String(epoch)} is not its last applied entry`);
            }
        }
        this.countReached(epoch, result);
        const convicted = result.convicted;
        this.convicted.set(epoch, convicted);
        for (const witness of convicted.filter((candidate) => !this.byzantine.has(candidate))) {
            this.violate(`honest witness ${witness} convicted at close ${String(epoch)}`);
        }
        const next = witnessSetOf(result.state, epoch + 2);
        if (next !== undefined) {
            this.sets.set(epoch + 2, next);
        }
        this.latestState = result.state;
    }

    // No forged entry is applied, even as a no-op, or held.
    private checkForgeries(epoch: number, result: CloseResult): void {
        for (const applied of result.applied.filter((item) => this.forged.has(item.entry.id))) {
            this.violate(`forgery: close ${String(epoch)} applied the forged entry ${applied.entry.id} of ${applied.account}`);
        }
        for (const [key, leaf] of result.state) {
            if (leaf.kind === "account" && leaf.pending.some((pending) => this.forged.has(pending.entry))) {
                this.violate(`forgery: close ${String(epoch)} holds a forged entry of ${key.slice("account:".length)}`);
            }
        }
    }

    private countReached(epoch: number, result: CloseResult): void {
        const before = this.latestState;
        for (const [key, leaf] of result.state) {
            if (leaf.kind === "checkpoint-key") {
                const earlier = before.get(key);
                this.reached.registered += earlier === undefined ? 1 : 0;
                this.reached.rotated += earlier?.kind === "checkpoint-key" && earlier.height !== leaf.height ? 1 : 0;
            }
            if (leaf.kind !== "account") {
                continue;
            }
            this.reached.pending += leaf.pending.length > 0 ? 1 : 0;
            this.reached.blocked += leaf.blocked ? 1 : 0;
            const earlier = before.get(key);
            if (earlier?.kind === "account" && earlier.pending.length > 0 && leaf.height > earlier.height) {
                this.reached.resolvedLate += 1;
            }
        }
        this.reached.noops += result.applied.filter((applied) => !applied.valid).length;
        this.reached.convicted += result.convicted.length;
        const next = witnessSetOf(result.state, epoch + 2)?.members.map((member) => `${member.witness}:${String(member.weight)}`).join(",");
        const current = witnessSetOf(result.state, epoch + 1)?.members.map((member) => `${member.witness}:${String(member.weight)}`).join(",");
        this.reached.setChanged += next !== current ? 1 : 0;
    }

    // Entries quorum-signed at each slot (epoch, account, height).
    private certifiable(): Map<string, Signed[]> {
        const out = new Map<string, Signed[]>();
        for (const [slot, entries] of this.votes) {
            const epoch = Number(slot.split("|")[0]);
            const set = this.sets.get(epoch);
            if (set === undefined) {
                continue;
            }
            const quorum = quorumOf(totalOf(set));
            const certified = [...entries.values()].filter((signed) => weightOf(set, signed.signers.keys()) >= quorum);
            if (certified.length > 0) {
                out.set(slot, certified);
            }
        }
        return out;
    }

    // Double-vote evidence against every witness that signed two conflicting quorum-signed entries, each item checked.
    public async conflicts(verify: Parameters<typeof checkEvidence>[3], ledger: string): Promise<ConflictReport> {
        const evidence: Evidence[] = [];
        const signers = new Set<string>();
        for (const pair of this.conflictingPairs()) {
            const [first, second] = pair;
            for (const [witness, signature] of first.signers) {
                const other = second.signers.get(witness);
                if (other === undefined) {
                    continue;
                }
                const item = doubleVote(ledger, { vote: first.vote, signature }, { vote: second.vote, signature: other });
                const check = await checkEvidence(item, ledger, (epoch) => this.sets.get(epoch), verify);
                if (check.ok) {
                    evidence.push(item);
                    signers.add(check.witness);
                }
            }
        }
        return { evidence, signers: [...signers].toSorted() };
    }

    private conflictingPairs(): [Signed, Signed][] {
        const pairs: [Signed, Signed][] = [];
        for (const certified of this.certifiable().values()) {
            for (let at = 1; at < certified.length; at++) {
                const [first] = certified;
                const second = certified[at];
                if (first !== undefined && second !== undefined) {
                    pairs.push([first, second]);
                }
            }
        }
        return pairs;
    }

    // The checks that need the whole run. `live` says the run had to decide close `target`; `outages` are the windows
    // during which a third or more of the weight was down, with `grace` for messages already in flight.
    public finish(target: number, live: boolean, outages: readonly Outage[], grace: number): string[] {
        const certifiable = this.certifiable();
        this.checkCertificates(certifiable);
        this.checkPrecommits();
        this.checkNothingLost();
        if (live && !this.closed.has(target)) {
            this.violate(`liveness: close ${String(target)} never decided (last ${String(this.lastClosed())})`);
        }
        for (const outage of outages) {
            const inside = (at: number): boolean => at >= outage.from + grace && at < outage.to;
            if (this.decisions.some((decision) => inside(decision.at)) || this.assembled.some((item) => inside(item.at))) {
                this.violate(`P8: something was decided or certified while a third of the weight was down`);
            }
        }
        return this.violations;
    }

    private checkCertificates(certifiable: Map<string, Signed[]>): void {
        for (const [slot, certified] of certifiable) {
            if (certified.length > 1) {
                this.violate(`P1a: conflicting entries certified at ${slot}`);
            }
            const [epoch, account, height] = slot.split("|");
            const later = certifiable.get(`${String(Number(epoch) + 1)}|${account ?? ""}|${height ?? ""}`) ?? [];
            if (later.some((signed) => certified.every((earlier) => earlier.vote.entry !== signed.vote.entry))) {
                this.violate(`P1a: conflicting entries certified across the window at ${slot}`);
            }
            const placed = this.chains.get(account ?? "")?.[Number(height) - 1];
            if (placed !== undefined && placed.epoch <= Number(epoch) + 1 && certified.every((signed) => signed.vote.entry !== placed.id)) {
                this.violate(`P1a: the entry certified at ${slot} is contradicted by the agreed chain`);
            }
        }
    }

    private checkPrecommits(): void {
        const decidedBy = new Map<number, Set<string>>();
        for (const [key, values] of this.precommits) {
            const epoch = Number(key.split(":")[0]);
            const set = this.sets.get(epoch);
            if (set === undefined) {
                continue;
            }
            for (const [value, witnesses] of values) {
                if (weightOf(set, witnesses) >= quorumOf(totalOf(set))) {
                    const ids = decidedBy.get(epoch) ?? new Set<string>();
                    ids.add(value);
                    decidedBy.set(epoch, ids);
                }
            }
        }
        for (const [epoch, ids] of decidedBy) {
            if (ids.size > 1) {
                this.violate(`P1b: precommits worth a quorum for ${String(ids.size)} values of close ${String(epoch)}`);
            }
        }
    }

    // A certificate an owner assembled (and lodged) in epoch e is applied once close e + 1 is decided, unless it is a log
    // account's registration (no checkpoint key in the state e started from): a close holds none, so one certified too
    // late for close e is asked for again (README, Checkpoint keys).
    private checkNothingLost(): void {
        for (const { owner, certificate } of this.assembled) {
            const { vote } = certificate;
            const start = vote.epoch === 0 ? this.genesisState : this.closed.get(vote.epoch - 1)?.result.state;
            const registration = vote.anchor !== undefined && start?.get(leafKeys.checkpointKey(vote.account)) === undefined;
            if (!this.closed.has(vote.epoch + 1) || registration) {
                continue;
            }
            const placed = this.chains.get(vote.account)?.[vote.height - 1];
            if (placed?.id !== vote.entry) {
                this.violate(
                    `lost: ${owner}'s entry ${vote.entry} certified in epoch ${String(vote.epoch)} is not applied by close ${String(vote.epoch + 1)}`,
                );
            }
        }
    }
}

const weightOf = (set: WitnessSet, witnesses: Iterable<string>): number => {
    let total = 0;
    for (const witness of witnesses) {
        total += set.members.find((member) => member.witness === witness)?.weight ?? 0;
    }
    return total;
};
