import { quorumOf } from "../amounts.js";
import { type AgreementOutput, newAgreement, type Oracle, receive, recheck, startAgreement, timeout, type TimeoutKind } from "../agreement.js";
import {
    type CloseCertificate,
    checkCloseCertificate,
    closeValueId,
    type CloseStatement,
    type Commit,
    type Inputs,
    isHidden,
    type SignedClose,
    signerOf,
} from "../close.js";
import { judgeValue, missingFor, newCloseJudge, noteCommit, noteInputs, noteOwnReveal, proposeValue, type Revealed, revealAndCommit } from "../closing.js";
import { type LedgerState, rulesOf } from "../ledger.js";
import type { CloseContext } from "../listing.js";
import { verifyWitness } from "../signing.js";
import { batchHash, type SignedBatch, totalOf } from "../witness.js";
import { acceptEquivocation, keepEvidence, newWitnessState } from "../witness-node.js";
import { epochOfMsg, HostBase, type Phase, type RevealPair } from "./host-base.js";
import type { Msg } from "./messages.js";
import type { Actor } from "./world.js";

/* AN HONEST WITNESS'S HOST in the simulation: the pure decisions of witness-node, closing and agreement, driven by the
   messages it receives and the timers it sets, on a clock that runs `skew` off the world's (certification is
   host-base.ts). Until it decides a close it regossips its own close statements and asks for what it lacks, which is
   what keeps the close live once the network calms. */

const FUTURE_MAX = 4096;

export class WitnessHost extends HostBase implements Actor<Msg> {
    protected ticking = false;
    protected readonly pairs = new Map<number, Map<string, RevealPair>>();
    protected future: { readonly from: string; readonly msg: Msg }[] = [];
    protected statements: SignedClose[] = [];
    protected heard: CloseCertificate | undefined;
    // Close statements already taken in, and its own already sent to everyone: neither is passed on again.
    protected readonly relayed = new WeakSet<SignedClose>();
    protected readonly sent = new WeakSet<SignedClose>();

    // Starts epoch 0's timers.
    public start(): void {
        this.enter(this.epoch, this.S, this.ctx);
    }

    protected readonly oracle: Oracle = {
        valid: (value) => {
            const verdict = judgeValue(this.cj, value);
            if (verdict === undefined) {
                this.want(missingFor(this.cj, value));
            }
            return verdict === true;
        },
        propose: () => proposeValue(this.cj),
    };

    // Enters epoch `epoch` from the agreed state `S`: a fresh witness state, close judge and agreement.
    protected enter(epoch: number, S: LedgerState, ctx: CloseContext): void {
        this.epoch = epoch;
        this.S = S;
        this.ctx = ctx;
        this.ws = newWitnessState(this.env.ledger, this.id, epoch, S);
        for (const item of [...this.evidenceNext.values()].slice(0, 16)) {
            keepEvidence(this.ws, item);
        }
        this.evidenceNext = new Map();
        this.cj = newCloseJudge(S, ctx, this.env.verify, this.env.independent === this.id ? undefined : this.env.shared.get(epoch));
        this.ag = newAgreement(this.env.ledger, epoch, this.id, this.ws.set, rulesOf(S).params);
        this.phase = "voting";
        this.revealed = undefined;
        this.statements = [];
        this.heard = undefined;
        this.waiting.clear();
        this.signedVotes = new Map();
        this.batchDue = false;
        this.later(ctx.epochEnd - this.local(), () => this.stop(epoch));
        const replay = this.future.filter((item) => epochOfMsg(item.msg) === epoch);
        this.future = this.future.filter((item) => (epochOfMsg(item.msg) ?? 0) > epoch);
        for (const item of replay) {
            this.env.world.at(this.env.world.now, () => this.receive(item.from, item.msg));
        }
    }

    public async receive(from: string, msg: Msg): Promise<void> {
        const epoch = epochOfMsg(msg);
        if (epoch !== undefined && epoch > this.epoch) {
            this.future.push({ from, msg });
            this.future = this.future.slice(-FUTURE_MAX);
            return;
        }
        await this.dispatch(from, msg);
    }

    protected async dispatch(from: string, msg: Msg): Promise<void> {
        switch (msg.kind) {
            case "certify":
                await this.onCertify(from, msg.tag, msg.request);
                return;
            case "lodge":
                await this.onLodge(from, msg.links);
                return;
            case "equivocation":
                await acceptEquivocation(this.ws, msg.proof, this.env.verifiers);
                return;
            case "close":
                await this.onClose(msg.signed);
                return;
            case "reveal":
                await this.onReveal(msg.commit, msg.inputs);
                return;
            case "want":
                this.onWant(from, msg.epoch, msg.witnesses);
                return;
            case "status":
                this.onStatus(from, msg.epoch);
                return;
            case "decided":
                await this.onDecided(msg.certificate);
                return;
            default:
                return;
        }
    }

    protected async stop(epoch: number): Promise<void> {
        if (epoch !== this.epoch || this.phase !== "voting") {
            return;
        }
        this.ws.stopped = true;
        this.phase = this.member() ? "stopped" : "listening";
        await this.seal();
        this.tick(epoch);
        if (this.phase === "stopped") {
            this.later(Math.floor(this.params.commitMs / 2), () => this.commit(epoch));
        }
    }

    protected salt(): string {
        return Array.from({ length: 32 }, () => this.env.world.random.int(256).toString(16).padStart(2, "0")).join("");
    }

    protected async commit(epoch: number): Promise<void> {
        if (epoch !== this.epoch || this.phase !== "stopped") {
            return;
        }
        await this.seal();
        this.revealed = await revealAndCommit(this.ws, this.ctx, new Date(this.local()).toISOString(), this.salt(), this.signer, this.env.verify);
        await this.afterCommit(epoch, this.revealed);
    }

    protected async afterCommit(epoch: number, revealed: Revealed): Promise<void> {
        this.phase = "committed";
        this.noteOwnCommit(revealed.commit);
        this.broadcast({ kind: "close", signed: revealed.commit });
        this.later(this.params.commitMs, () => this.reveal(epoch));
        await this.maybeReveal();
    }

    protected noteOwnCommit(commit: SignedClose): void {
        if (commit.statement.kind === "commit") {
            noteCommit(this.cj, commit.statement);
        }
    }

    protected commitWeight(): number {
        let total = 0;
        for (const member of this.ws.set.members) {
            total += this.cj.commits.has(member.witness) ? member.weight : 0;
        }
        return total;
    }

    protected async maybeReveal(): Promise<void> {
        if (this.phase === "committed" && this.commitWeight() >= quorumOf(totalOf(this.ws.set))) {
            await this.reveal(this.epoch);
        }
    }

    protected async reveal(epoch: number): Promise<void> {
        const revealed = this.revealed;
        if (epoch !== this.epoch || this.phase !== "committed" || revealed === undefined) {
            return;
        }
        this.phase = "revealed";
        noteOwnReveal(this.cj, revealed);
        this.keepPair(epoch, this.id, { commit: revealed.commit, inputs: revealed.inputs });
        this.broadcast({ kind: "reveal", commit: revealed.commit, inputs: revealed.inputs });
        this.later(this.params.revealMs, () => this.agree(epoch));
        await Promise.resolve();
    }

    protected async agree(epoch: number): Promise<void> {
        if (epoch !== this.epoch || (this.phase !== "revealed" && this.phase !== "stopped" && this.phase !== "committed")) {
            return;
        }
        this.phase = "agreeing";
        await this.handle(startAgreement(this.ag, this.oracle));
    }

    // What the agreement asks for: statements signed and sent (to itself too), timers set, evidence kept, a decision.
    protected async handle(out: AgreementOutput): Promise<void> {
        const epoch = this.epoch;
        for (const item of out.evidence) {
            await this.keep(item);
        }
        for (const said of out.send) {
            const signed: SignedClose = { statement: said, sig: await this.signer("ledger.close", said) };
            this.statements.push(signed);
            this.env.observer.recordStatement(signed);
            await this.sendStatement(signed);
        }
        for (const timer of out.timers) {
            this.later(timer.afterMs, () => this.onTimeout(epoch, timer.kind, timer.round));
        }
        if (out.decided !== undefined) {
            await this.decide(out.decided);
        }
    }

    // Sends one of its own close statements to every witness and to itself.
    protected async sendStatement(signed: SignedClose): Promise<void> {
        this.sent.add(signed);
        this.broadcast({ kind: "close", signed });
        this.send(this.id, { kind: "close", signed });
        await Promise.resolve();
    }

    protected async onTimeout(epoch: number, kind: TimeoutKind, round: number): Promise<void> {
        if (epoch === this.epoch && this.phase === "agreeing") {
            await this.handle(timeout(this.ag, kind, round, this.oracle));
        }
    }

    protected async verifyStatement(statement: CloseStatement, sig: SignedClose["sig"]): Promise<boolean> {
        const member = this.ws.set.members.find((candidate) => candidate.witness === signerOf(statement));
        return member !== undefined && (await verifyWitness(this.env.verify, member.key, "ledger.close", statement, sig));
    }

    protected async onClose(signed: SignedClose): Promise<void> {
        const said = signed.statement;
        if (this.relayed.has(signed) || said.epoch !== this.epoch || said.ledger !== this.env.ledger || !(await this.verifyStatement(said, signed.sig))) {
            return;
        }
        if (said.kind === "commit") {
            this.onCommit(said);
            await this.maybeReveal();
            return;
        }
        if (said.kind !== "reveal") {
            // Gossip: every statement is passed on once, so what one honest witness holds every honest witness gets.
            this.relayed.add(signed);
            if (!this.sent.has(signed)) {
                this.broadcast({ kind: "close", signed });
            }
            await this.handle(receive(this.ag, signed, this.oracle));
        }
    }

    protected onCommit(commit: Commit): void {
        noteCommit(this.cj, commit);
    }

    protected keepPair(epoch: number, witness: string, pair: RevealPair): void {
        const byWitness = this.pairs.get(epoch) ?? new Map<string, RevealPair>();
        if (!byWitness.has(witness)) {
            byWitness.set(witness, pair);
        }
        this.pairs.set(epoch, byWitness);
    }

    protected async onReveal(commit: SignedClose, inputs: Inputs): Promise<void> {
        const said = inputs.reveal.statement;
        if (said.kind !== "reveal" || said.epoch !== this.epoch || commit.statement.kind !== "commit" || commit.statement.witness !== said.witness) {
            return;
        }
        if (this.cj.reveals.has(said.witness)) {
            return;
        }
        if (await this.verifyStatement(commit.statement, commit.sig)) {
            this.onCommit(commit.statement);
        }
        const verified = await noteInputs(this.cj, inputs);
        if (verified !== undefined) {
            this.keepPair(this.epoch, said.witness, { commit, inputs });
            await this.scanHidden(inputs);
        }
        await this.maybeReveal();
        await this.afterInputs();
    }

    // A batch header this witness holds (cited by a certificate) that the reveal left out: hidden-batch evidence.
    protected async scanHidden(inputs: Inputs): Promise<void> {
        const reveal = inputs.reveal.statement;
        if (reveal.kind !== "reveal") {
            return;
        }
        const seen = new Map<string, SignedBatch>();
        for (const certificate of this.ws.certificates.values()) {
            for (const part of certificate.signatures) {
                if (part.witness === reveal.witness && part.batch.epoch === reveal.epoch) {
                    seen.set(batchHash(part.batch), { header: part.batch, sig: part.sig });
                }
            }
        }
        for (const [id, batch] of seen) {
            if (isHidden(reveal, batch.header, id)) {
                await this.keep({ kind: "hidden-batch", ledger: this.env.ledger, witness: reveal.witness, reveal: inputs.reveal, batch });
            }
        }
    }

    protected async afterInputs(): Promise<void> {
        if (this.heard !== undefined) {
            await this.adopt(this.heard);
            return;
        }
        if (this.phase === "agreeing") {
            await this.handle(recheck(this.ag, this.oracle));
        }
    }

    protected want(witnesses: readonly string[]): void {
        if (witnesses.length > 0) {
            this.broadcast({ kind: "want", epoch: this.epoch, witnesses });
        }
    }

    protected onWant(from: string, epoch: number, witnesses: readonly string[]): void {
        const byWitness = this.pairs.get(epoch);
        for (const witness of witnesses) {
            const pair = byWitness?.get(witness);
            if (pair !== undefined) {
                this.send(from, { kind: "reveal", commit: pair.commit, inputs: pair.inputs });
            }
        }
    }

    protected onStatus(from: string, epoch: number): void {
        const certificate = this.closes.get(epoch);
        if (certificate !== undefined) {
            this.send(from, { kind: "decided", certificate });
        }
    }

    protected async onDecided(certificate: CloseCertificate): Promise<void> {
        if (certificate.value.epoch !== this.epoch || this.closes.has(this.epoch) || this.heard !== undefined) {
            return;
        }
        if (!(await checkCloseCertificate(certificate, this.ws.set, this.env.verify)).ok) {
            return;
        }
        this.heard = certificate;
        await this.adopt(certificate);
    }

    // A close certificate of this epoch heard from another witness: adopted once this witness computes its value too.
    protected async adopt(certificate: CloseCertificate): Promise<void> {
        const verdict = judgeValue(this.cj, certificate.value);
        if (verdict === undefined) {
            this.want(missingFor(this.cj, certificate.value));
            return;
        }
        if (!verdict) {
            this.env.observer.violations.push(`P2: ${this.id} finds the certified close of epoch ${String(this.epoch)} invalid`);
            this.heard = undefined;
            return;
        }
        await this.decide(certificate);
    }

    protected async decide(certificate: CloseCertificate): Promise<void> {
        const { epoch } = certificate.value;
        if (epoch !== this.epoch || this.closes.has(epoch)) {
            return;
        }
        const result = this.cj.values.get(closeValueId(certificate.value))?.result;
        if (result === undefined) {
            this.env.observer.violations.push(`${this.id} decided a close it never computed`);
            return;
        }
        this.closes.set(epoch, certificate);
        this.env.observer.recordDecision(this.id, certificate, result, this.env.world.now);
        this.broadcast({ kind: "decided", certificate });
        const params = rulesOf(result.state).params;
        this.enter(epoch + 1, result.state, {
            ledger: this.env.ledger,
            epoch: epoch + 1,
            epochEnd: Date.parse(certificate.value.closedAt) + params.epochMs,
            previous: closeValueId(certificate.value),
        });
        await Promise.resolve();
    }

    // Until it decides, a closing witness regossips its own statements and asks for the close certificate.
    protected tick(epoch: number): void {
        if (this.ticking) {
            return;
        }
        this.ticking = true;
        const run = (): void => {
            if (epoch !== this.epoch) {
                this.ticking = false;
                if (this.phase !== "voting") {
                    this.tick(this.epoch);
                }
                return;
            }
            this.regossip();
            this.later(this.env.gossipMs, run);
        };
        this.later(this.env.gossipMs, run);
    }

    protected regossip(): void {
        this.broadcast({ kind: "status", epoch: this.epoch });
        const revealed = this.revealed;
        if (revealed !== undefined && (this.phase === "revealed" || this.phase === "agreeing")) {
            this.broadcast({ kind: "reveal", commit: revealed.commit, inputs: revealed.inputs });
        } else if (revealed !== undefined && this.phase === "committed") {
            this.broadcast({ kind: "close", signed: revealed.commit });
        }
        for (const signed of this.statements) {
            const said = signed.statement;
            if (said.kind !== "commit" && said.kind !== "reveal" && said.round >= this.ag.round - 1) {
                this.broadcast({ kind: "close", signed });
            }
        }
        this.regossipProposal();
    }

    // The round's proposal, and the prevotes that justify its valid round (Tendermint's proof of lock), which a witness
    // that missed them needs before it may prevote the value.
    protected regossipProposal(): void {
        const proposal = this.ag.proposals.get(this.ag.round);
        if (proposal === undefined) {
            return;
        }
        for (const signed of this.ag.slots.values()) {
            if (signed.statement.kind === "proposal" && signed.statement.round === this.ag.round) {
                this.broadcast({ kind: "close", signed });
            }
        }
        if (proposal.validRound >= 0) {
            const id = closeValueId(proposal.value);
            for (const tally of this.ag.prevotes.get(proposal.validRound)?.values() ?? []) {
                if (tally.value === id) {
                    this.broadcast({ kind: "close", signed: tally.signed });
                }
            }
        }
        if (judgeValue(this.cj, proposal.value) === undefined) {
            this.want(missingFor(this.cj, proposal.value));
        }
    }

    public get currentPhase(): Phase {
        return this.phase;
    }
}
