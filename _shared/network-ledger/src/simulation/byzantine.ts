import { sha256 } from "@noble/hashes/sha2.js";
import { checkpointBody, type Entry, entryLeaf, inclusionProof, originOf, rootOf, toBase64, toHex, utf8 } from "@intentic/network-protocol";
import { bodyKey, type ChainEntry, checkpointKeyFor, keyDigest, logKeyOf, readEntry } from "../chain.js";
import type { CloseStatement, Commit, Reveal, SignedClose } from "../close.js";
import { type Revealed, revealAndCommit } from "../closing.js";
import { hashOf, type HsigPublicKey } from "../codec.js";
import type { EntryProof } from "../entries.js";
import { accountOf, emptyAccount } from "../ledger.js";
import type { CloseContext } from "../listing.js";
import type { LedgerState } from "../ledger.js";
import type { ConsensusRecord } from "../records.js";
import { type CertifyRequest, type Vote, voteId } from "../witness.js";
import { judge, knownHead } from "../witness-node.js";
import { checkpointSignedBy } from "../signing.js";
import { amount, authorizeRecord, recordBase, type SimKey, T0, timeRkey } from "./kit.js";
import { WitnessHost } from "./witness-host.js";

/* A BYZANTINE WITNESS: an honest host with some rules broken, as the brief's adversary does. It may
   - vote for anything it is asked, conflicting entries included (with the others, collusion with a double-spending owner);
   - equivocate in the agreement: a different proposal, prevote or precommit to different witnesses, both to some;
   - withhold its commit and reveal; reveal a state root its inputs do not give; leave its last batch out of its reveal;
   - forge entries for log accounts: a log of its own making under the account's origin, its checkpoint signed by its
     own key, holding an AuthorizeAction that names that key and a transfer above it and beside it, each voted for and
     served behind its reveal, and asked of the honest witnesses (README, Checkpoint keys: none may be held or applied).
   Its signatures are its own key's, so what it does is attributable: the observer and honest witnesses turn it into
   evidence. */

export interface Misbehaviour {
    readonly votesAnything: boolean;
    readonly equivocatesClose: boolean;
    readonly withholds: boolean;
    readonly wrongState: boolean;
    readonly hidesBatch: boolean;
    readonly forgesLogs: boolean;
}

export const HONEST: Misbehaviour = { votesAnything: false, equivocatesClose: false, withholds: false, wrongState: false, hidesBatch: false, forgesLogs: false };

const FEE = 100_000;

// An entry a forger made up, its body and its vote.
interface Forged {
    readonly id: string;
    readonly proof: EntryProof;
    readonly vote: Vote;
}
// How many log accounts a forger picks each epoch.
const VICTIMS = 3;

export class ByzantineHost extends WitnessHost {
    private readonly forced = new Map<string, number>();
    public misbehaviour: Misbehaviour = HONEST;

    protected override async onCertify(from: string, tag: string, request: CertifyRequest): Promise<void> {
        if (!this.misbehaviour.votesAnything || request.epoch !== this.epoch || this.ws.stopped) {
            await super.onCertify(from, tag, request);
            return;
        }
        const judgement = await judge(this.ws, request, this.env.verifiers);
        if (judgement.ok) {
            await super.onCertify(from, tag, request);
            return;
        }
        const read = await readEntry(request.entry, this.env.ledger, this.ws.agreed, this.env.verifiers);
        const height = read.ok ? this.heightFor(read.entry) : undefined;
        if (!read.ok || height === undefined) {
            this.send(from, { kind: "refused", tag, reason: read.ok ? "not-head" : read.reason, epoch: this.epoch });
            return;
        }
        const key = await this.keyFor(read.entry);
        if (read.entry.position !== undefined && key === undefined) {
            this.send(from, { kind: "refused", tag, reason: "signature", epoch: this.epoch });
            return;
        }
        const vote: Vote = { v: 1, kind: "vote", ledger: this.env.ledger, epoch: this.epoch, account: read.entry.account, height, entry: read.entry.id };
        if (read.entry.record.previous !== undefined) {
            vote.previous = read.entry.record.previous;
        }
        if (read.entry.position !== undefined && key !== undefined) {
            vote.anchor = { seq: read.entry.position.seq, size: read.entry.position.size, root: read.entry.position.root, key: keyDigest(key) };
        }
        const id = voteId(vote);
        if (!this.forced.has(id)) {
            this.forced.set(read.entry.id, height);
            this.forced.set(id, height);
            this.ws.open.push(vote);
            this.ws.entries.set(bodyKey(read.entry.id, vote.anchor), read.entry.proof);
        }
        this.answerWhenSigned(from, tag, id, this.signedVotes.get(id));
    }

    // The checkpoint key its forced vote names: the key in force at the head it knows, or a registration's own, whichever
    // signed the entry's checkpoint. With neither it does not vote: its own reveal would not list.
    private async keyFor(entry: ChainEntry): Promise<HsigPublicKey | undefined> {
        for (const key of [knownHead(this.ws, entry.account).checkpointKey, checkpointKeyFor(entry, undefined)]) {
            if (key !== undefined && entry.proof.kind === "log" && (await checkpointSignedBy(this.env.verify, key, entry.proof.log.checkpoint))) {
                return key;
            }
        }
        return undefined;
    }

    // Each epoch, at a moment of its own, it forges entries for a few log accounts.
    protected override enter(epoch: number, S: LedgerState, ctx: CloseContext): void {
        super.enter(epoch, S, ctx);
        const victims = this.env.logAccounts.filter((account) => account !== this.id);
        if (this.misbehaviour.forgesLogs && victims.length > 0) {
            const random = this.env.world.random;
            this.later(random.between(1000, Math.max(2000, ctx.epochEnd - this.local() - 10_000)), () => this.forge(epoch, victims));
        }
    }

    private async forge(epoch: number, victims: readonly string[]): Promise<void> {
        if (epoch !== this.epoch || this.ws.stopped) {
            return;
        }
        const random = this.env.world.random;
        const forger = this.env.crypto.keyOf(`forger ${this.id}`);
        // Its forgeries sit in a batch of their own, whole: hiding a batch hides all of them or none.
        await this.seal();
        for (let count = Math.min(VICTIMS, victims.length); count > 0; count--) {
            const victim = random.pick(victims);
            const agreed = accountOf(this.ws.agreed, victim) ?? emptyAccount();
            const transfer = (previous: string | undefined): ConsensusRecord => ({
                ...recordBase(this.env.ledger, previous, FEE),
                "@type": "MoneyTransfer",
                recipient: { "@id": this.id },
                amount: amount(Math.max(1, Math.min(1_000_000, agreed.balance - FEE))),
            });
            const authorize = this.forgedEntry(victim, authorizeRecord(this.env.ledger, agreed.head, forger.key, FEE), agreed.height + 1, forger);
            const above = this.forgedEntry(victim, transfer(authorize.id), agreed.height + 2, forger);
            const beside = this.forgedEntry(victim, transfer(agreed.head), agreed.height + 1, forger);
            for (const forged of [authorize, above, beside]) {
                this.env.observer.noteForged(forged.id);
                this.ws.open.push(forged.vote);
                this.ws.entries.set(bodyKey(forged.id, forged.vote.anchor), forged.proof);
                for (const witness of this.env.witnesses.filter((candidate) => candidate !== this.id)) {
                    this.send(witness, { kind: "certify", tag: forged.id, request: { v: 1, ledger: this.env.ledger, epoch, entry: forged.proof, chain: [] } });
                }
            }
        }
        await this.seal();
    }

    // One entry of a log it makes up for `account`: a put at its type's key, at the next seq of the account's agreed log,
    // in a tree of filler leaves, under a checkpoint `key` signs, with its vote.
    private forgedEntry(account: string, record: ConsensusRecord, height: number, forger: SimKey): Forged {
        const random = this.env.world.random;
        const address = account.slice("inp://".length);
        const seq = accountOf(this.ws.agreed, account)?.anchor?.size ?? 0;
        // Its own moment, so no two of its forgeries for different accounts are the same entry (an entry does not name its log).
        const moment = new Date(T0 + random.int(1_000_000_000)).toISOString();
        const entry: Entry = { v: 2, seq, at: moment, op: "put", key: logKeyOf(record, this.env.ledger) ?? `${record["@type"]}/${timeRkey(random)}`, record };
        const leaves = [...Array.from({ length: seq }, (_, at) => sha256(utf8(`filler ${account} ${String(at)} ${String(random.next())}`))), entryLeaf(entry)];
        const root = rootOf(leaves);
        const body = checkpointBody({ origin: originOf(address), size: leaves.length, root, publishedAt: new Date(T0).toISOString() });
        const checkpoint = { body, sig: this.env.crypto.signCheckpoint(forger, body), fingerprint: `forged by ${this.id}` };
        const proof: EntryProof = { kind: "log", log: { account, entry, checkpoint, inclusion: inclusionProof(seq, leaves).map((hash) => toBase64(hash)), consistency: [] } };
        const id = toHex(entryLeaf(entry));
        const vote: Vote = { v: 1, kind: "vote", ledger: this.env.ledger, epoch: this.epoch, account, height, entry: id, anchor: { seq, size: leaves.length, root: toHex(root), key: keyDigest(forger.key) } };
        if (record.previous !== undefined) {
            vote.previous = record.previous;
        }
        return { id, proof, vote };
    }

    // The height an entry would take after the entry it names, wherever this witness has seen that one.
    private heightFor(entry: ChainEntry): number | undefined {
        const previous = entry.record.previous;
        if (previous === undefined) {
            return 1;
        }
        const head = knownHead(this.ws, entry.account);
        const agreed = accountOf(this.ws.agreed, entry.account);
        if (previous === head.id || previous === agreed?.head) {
            return (previous === head.id ? head.height : (agreed?.height ?? 0)) + 1;
        }
        for (const [height, cast] of this.ws.votes.get(entry.account) ?? []) {
            if (cast.entry.id === previous) {
                return height + 1;
            }
        }
        const forced = this.forced.get(previous);
        return forced === undefined ? undefined : forced + 1;
    }

    // A conflicting twin of one of its statements: nil for a value and a value for nil, another clock for a proposal.
    private twinOf(said: CloseStatement): CloseStatement | undefined {
        if (said.kind === "prevote" || said.kind === "precommit") {
            const proposal = this.ag.proposals.get(said.round);
            const other = said.value === null ? (proposal === undefined ? hashOf({ twin: said }) : hashOf(proposal.value)) : null;
            return { ...said, value: other };
        }
        if (said.kind === "proposal") {
            return { ...said, value: { ...said.value, closedAt: new Date(Date.parse(said.value.closedAt) + 1).toISOString() } };
        }
        return undefined;
    }

    protected override async sendStatement(signed: SignedClose): Promise<void> {
        const twin = this.misbehaviour.equivocatesClose ? this.twinOf(signed.statement) : undefined;
        if (twin === undefined) {
            await super.sendStatement(signed);
            return;
        }
        const other: SignedClose = { statement: twin, sig: await this.signer("ledger.close", twin) };
        this.env.observer.recordStatement(other);
        for (const witness of this.env.witnesses.filter((candidate) => candidate !== this.id)) {
            const draw = this.env.world.random.next();
            if (draw < 0.9) {
                this.send(witness, { kind: "close", signed: draw < 0.45 ? signed : other });
            } else {
                this.send(witness, { kind: "close", signed });
                this.send(witness, { kind: "close", signed: other });
            }
        }
        this.sent.add(signed);
        this.sent.add(other);
        this.send(this.id, { kind: "close", signed });
    }

    protected override async commit(epoch: number): Promise<void> {
        if (this.misbehaviour.withholds) {
            if (epoch === this.epoch && this.phase === "stopped") {
                this.later(this.params.commitMs + this.params.revealMs, () => this.agree(epoch));
            }
            return;
        }
        if (this.misbehaviour.hidesBatch && epoch === this.epoch && this.phase === "stopped" && this.ws.batches.length > 1) {
            await this.seal();
            this.ws.batches.pop();
        }
        if (!this.misbehaviour.wrongState) {
            await super.commit(epoch);
            return;
        }
        if (epoch !== this.epoch || this.phase !== "stopped") {
            return;
        }
        await this.seal();
        const honest = await revealAndCommit(this.ws, this.ctx, new Date(this.local()).toISOString(), this.salt(), this.signer, this.env.verify);
        this.revealed = await this.lie(honest);
        await this.afterCommit(epoch, this.revealed);
    }

    // The same reveal with a state root nothing gives, signed and committed to afresh.
    private async lie(honest: Revealed): Promise<Revealed> {
        if (honest.reveal.statement.kind !== "reveal") {
            return honest;
        }
        const reveal: Reveal = { ...honest.reveal.statement, state: hashOf({ lie: honest.reveal.statement.state }) };
        const signedReveal: SignedClose = { statement: reveal, sig: await this.signer("ledger.close", reveal) };
        const commit: Commit = { v: 1, kind: "commit", ledger: this.env.ledger, epoch: this.epoch, witness: this.id, digest: hashOf(reveal) };
        return {
            commit: { statement: commit, sig: await this.signer("ledger.close", commit) },
            reveal: signedReveal,
            inputs: { ...honest.inputs, reveal: signedReveal },
            verified: { ...honest.verified, reveal, digest: hashOf(reveal) },
            result: honest.result,
        };
    }
}
