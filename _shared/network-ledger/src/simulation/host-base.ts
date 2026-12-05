import { type AgreementState, newAgreement } from "../agreement.js";
import type { EntryVerifiers } from "../chain.js";
import type { CloseCertificate, Evidence, Inputs, SignedClose } from "../close.js";
import { type CloseJudge, newCloseJudge, type Revealed, type SharedWork } from "../closing.js";
import { checkEvidence, doubleVote } from "../evidence.js";
import { type LedgerState, rulesOf } from "../ledger.js";
import type { CloseContext } from "../listing.js";
import type { Params } from "../params.js";
import type { HsigVerifier, WitnessSigner } from "../signing.js";
import { type Certificate, type CertifyRequest, type ChainLink, type Vote, voteId, type VoteSignature } from "../witness.js";
import { acceptEquivocation, castVote, judge, keepEvidence, lodge, newWitnessState, signBatch, type WitnessState } from "../witness-node.js";
import type { SimCrypto, SimKey } from "./kit.js";
import type { Msg } from "./messages.js";
import type { Observer } from "./observer.js";
import type { World } from "./world.js";

/* A WITNESS'S HOST WHILE AN EPOCH RUNS, the part of witness-host.ts that certifies: certify requests judged and
   answered once the vote's batch is signed, certificates lodged, owner equivocations passed on, and double-vote evidence
   drawn from two certificates for one height. Everything it holds is persisted: a crash loses only the messages that
   arrive while it is down, and its timers fire when it restarts. */

export interface HostEnv {
    readonly world: World<Msg>;
    readonly crypto: SimCrypto;
    readonly ledger: string;
    readonly verify: HsigVerifier;
    readonly verifiers: EntryVerifiers;
    readonly observer: Observer;
    // Every witness that may ever be in a set: who close messages go to.
    readonly witnesses: readonly string[];
    // Close computations shared by the replicas (each a pure function of the agreed state and the reveals listed),
    // except the one `independent` replica, which computes everything itself: P2 compares it with the rest.
    readonly shared: SharedByEpoch;
    readonly independent: string;
    readonly gossipMs: number;
    // The log accounts of the run, registered or not: what a forging Byzantine witness forges entries for.
    readonly logAccounts: readonly string[];
}

// The close work replicas share, one record per epoch (a replica of a diverged state would not share it: P2 catches that
// through the independent replica first).
export class SharedByEpoch {
    private readonly byEpoch = new Map<number, SharedWork>();
    public get(epoch: number): SharedWork {
        let work = this.byEpoch.get(epoch);
        if (work === undefined) {
            work = { singles: new Map(), unions: new Map(), checks: new WeakMap() };
            this.byEpoch.set(epoch, work);
            this.byEpoch.delete(epoch - 3);
        }
        return work;
    }
}

export type Phase = "voting" | "stopped" | "committed" | "revealed" | "agreeing" | "listening";

export interface RevealPair {
    readonly commit: SignedClose;
    readonly inputs: Inputs;
}

export interface SignedVote {
    readonly vote: Vote;
    readonly signature: VoteSignature;
}

export class HostBase {
    protected epoch = 0;
    protected S: LedgerState;
    protected ctx: CloseContext;
    protected ws: WitnessState;
    protected cj: CloseJudge;
    protected ag: AgreementState;
    protected phase: Phase = "voting";
    protected revealed: Revealed | undefined;
    protected readonly signer: WitnessSigner;
    protected readonly waiting = new Map<string, Set<string>>();
    protected batchDue = false;
    protected readonly closes = new Map<number, CloseCertificate>();
    // Every vote it signed this epoch, by vote id: what it answers a repeated request with.
    protected signedVotes = new Map<string, SignedVote>();
    protected evidenceNext = new Map<string, Evidence>();

    public constructor(
        public readonly id: string,
        protected readonly key: SimKey,
        protected readonly env: HostEnv,
        protected readonly skew: number,
        S: LedgerState,
        ctx: CloseContext,
    ) {
        this.signer = env.crypto.witnessSigner(key);
        this.S = S;
        this.ctx = ctx;
        this.ws = newWitnessState(env.ledger, id, 0, S);
        this.cj = newCloseJudge(S, ctx, env.verify, env.shared.get(0));
        this.ag = newAgreement(env.ledger, 0, id, this.ws.set, rulesOf(S).params);
    }

    public get params(): Params {
        return rulesOf(this.S).params;
    }

    protected local(): number {
        return this.env.world.now + this.skew;
    }

    protected later(ms: number, run: () => Promise<void> | void): void {
        this.env.world.after(this.id, ms, run);
    }

    protected member(): boolean {
        return this.ws.set.members.some((member) => member.witness === this.id);
    }

    protected send(to: string, msg: Msg): void {
        this.env.world.send(this.id, to, msg);
    }

    protected broadcast(msg: Msg): void {
        for (const witness of this.env.witnesses) {
            if (witness !== this.id) {
                this.send(witness, msg);
            }
        }
    }

    protected async onCertify(from: string, tag: string, request: CertifyRequest): Promise<void> {
        const judgement = await judge(this.ws, request, this.env.verifiers);
        if (!judgement.ok) {
            if (judgement.equivocation !== undefined && (await acceptEquivocation(this.ws, judgement.equivocation, this.env.verifiers))) {
                this.broadcast({ kind: "equivocation", proof: judgement.equivocation });
            }
            this.send(from, { kind: "refused", tag, reason: judgement.reason, epoch: this.epoch });
            return;
        }
        const cast = castVote(this.ws, judgement);
        if (cast === undefined) {
            this.send(from, { kind: "refused", tag, reason: "busy", epoch: this.epoch });
            return;
        }
        this.answerWhenSigned(
            from,
            tag,
            voteId(cast.vote),
            cast.signature === undefined ? undefined : { vote: cast.vote, signature: cast.signature },
        );
    }

    // Answers at once with a vote already signed, or once the batch it waits in is.
    protected answerWhenSigned(from: string, tag: string, id: string, signed: SignedVote | undefined): void {
        if (signed !== undefined) {
            this.send(from, { kind: "voted", tag, vote: signed.vote, signature: signed.signature });
            return;
        }
        const waiting = this.waiting.get(id) ?? new Set<string>();
        waiting.add(`${from}\n${tag}`);
        this.waiting.set(id, waiting);
        if (this.ws.open.length >= this.params.batchMaxVotes) {
            this.env.world.at(this.env.world.now, () => this.seal());
        } else if (!this.batchDue) {
            this.batchDue = true;
            const epoch = this.epoch;
            this.later(this.params.batchMaxMs, () => (epoch === this.epoch ? this.seal() : undefined));
        }
    }

    // Signs every open vote and answers the owners waiting for them.
    protected async seal(): Promise<void> {
        this.batchDue = false;
        while (this.ws.open.length > 0) {
            const signed = await signBatch(this.ws, this.signer, this.params.batchMaxVotes);
            this.env.observer.recordVotes(signed);
            for (const { vote, signature } of signed) {
                const id = voteId(vote);
                this.signedVotes.set(id, { vote, signature });
                for (const waiter of this.waiting.get(id) ?? []) {
                    const [owner = "", tag = ""] = waiter.split("\n");
                    this.send(owner, { kind: "voted", tag, vote, signature });
                }
                this.waiting.delete(id);
            }
        }
    }

    protected async onLodge(from: string, links: readonly ChainLink[]): Promise<void> {
        const result = await lodge(this.ws, links, this.env.verifiers);
        for (const proof of result.equivocations) {
            this.broadcast({ kind: "equivocation", proof });
        }
        for (const refusal of result.refused) {
            const link = links.find((candidate) => candidate.certificate.vote.entry === refusal.entry);
            if (link !== undefined) {
                await this.conflictEvidence(link.certificate);
            }
        }
        this.send(from, { kind: "lodged", epoch: this.epoch, accepted: result.accepted });
    }

    // A certificate for another entry at a height this witness holds a certificate for: everyone who signed both
    // double-voted, and the evidence goes into the next reveal this witness makes.
    protected async conflictEvidence(certificate: Certificate): Promise<void> {
        const { vote } = certificate;
        for (const held of this.ws.certificates.values()) {
            const same =
                held.vote.epoch === vote.epoch &&
                held.vote.account === vote.account &&
                held.vote.height === vote.height &&
                held.vote.entry !== vote.entry;
            if (!same) {
                continue;
            }
            for (const part of held.signatures) {
                const other = certificate.signatures.find((candidate) => candidate.witness === part.witness);
                if (other !== undefined) {
                    await this.keep(doubleVote(this.env.ledger, { vote: held.vote, signature: part }, { vote, signature: other }));
                }
            }
        }
    }

    // Evidence checked and kept: in this epoch's reveal if it is not yet made, else the next.
    protected async keep(item: Evidence): Promise<void> {
        const check = await checkEvidence(item, this.env.ledger, (epoch) => this.env.observer.setOf(epoch), this.env.verify);
        if (!check.ok) {
            return;
        }
        if ((this.phase === "voting" || this.phase === "stopped") && this.ws.evidence.size < 16) {
            keepEvidence(this.ws, item);
        } else {
            this.evidenceNext.set(check.hash, item);
        }
    }

    // For tests: what the host holds.
    public get state(): WitnessState {
        return this.ws;
    }
    public get currentEpoch(): number {
        return this.epoch;
    }
    public closeOf(epoch: number): CloseCertificate | undefined {
        return this.closes.get(epoch);
    }
    public evidenceHeld(): Evidence[] {
        return [...this.ws.evidence.values(), ...this.evidenceNext.values()];
    }
}

// The epoch a message is about, when the host should hold it until it gets there (certify requests are answered at
// once: `wrong-epoch` tells the owner where the witness is).
export const epochOfMsg = (msg: Msg): number | undefined => {
    switch (msg.kind) {
        case "close":
            return msg.signed.statement.epoch;
        case "reveal":
            return msg.inputs.reveal.statement.epoch;
        case "decided":
            return msg.certificate.value.epoch;
        default:
            return undefined;
    }
};
