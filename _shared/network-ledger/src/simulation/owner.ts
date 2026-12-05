import { quorumOf } from "../amounts.js";
import { logKeyOf } from "../chain.js";
import { personhoodAccountOf } from "../codec.js";
import type { EntryProof } from "../entries.js";
import { accountOf, emptyAccount, type AccountLeaf } from "../ledger.js";
import { type ConsensusRecord, ConsensusRecordSchema } from "../records.js";
import type { HsigVerifier } from "../signing.js";
import { type Certificate, type ChainLink, checkCertificate, type Refusal, totalOf, voteId, type WitnessSet } from "../witness.js";
import { amount, type BuiltEntry, keyEntry, type RecordBase, recordBase, type SimCrypto, type SimKey, SimLog, timeRkey } from "./kit.js";
import type { SignedVote } from "./host-base.js";
import type { Msg } from "./messages.js";
import type { Latest, Observer } from "./observer.js";
import type { Actor, World } from "./world.js";

/* AN OWNER'S CLIENT in the simulation: it signs entries on its account's chain, asks every witness of the epoch to
   certify each, assembles the certificate once votes worth a quorum agree, and lodges it with every witness, retrying
   what the network lost. One position is in flight at a time. It learns the epoch and its agreed account from the
   latest close (a light client in life) and, when the epoch moves on, lodges late what the close left pending and asks
   again for what was not certified. A double-spending owner signs two entries at one height and sends them from two
   places at once: racing, or split so each half of the honest witnesses sees only one (what colluding witnesses need).
   An owner signs with a personhood key (its key chain) or puts its records in its log (a log account: a verifier, a
   registry, an author), whose checkpoints it signs with the key it last authorized (a rotation's own checkpoint with the
   key it replaces); subclasses (governance.ts, AuthorNode) choose what to write instead of the random transfers and
   burns. */

const FEE = 100_000;

export type DoubleSpend = "none" | "race" | "split";

export interface OwnerEnv {
    readonly world: World<Msg>;
    readonly crypto: SimCrypto;
    readonly ledger: string;
    readonly verify: HsigVerifier;
    readonly observer: Observer;
    readonly accounts: readonly string[];
    readonly registries: readonly string[];
    // No new entries in epochs from this one, so the run can settle.
    readonly lastEntryEpoch: number;
    // Witnesses the split double spend sends both entries to (colluders); the rest are split in two.
    readonly colluders: readonly string[];
}

interface Attempt {
    readonly built: BuiltEntry;
    readonly height: number;
    readonly signed: Map<string, SignedVote>;
    readonly answered: Set<string>;
    certificate?: Certificate;
}

const TRANSIENT: ReadonlySet<Refusal> = new Set<Refusal>(["closing", "wrong-epoch", "busy", "not-head", "pending"]);

export class OwnerNode implements Actor<Msg> {
    // The epoch it follows, and its account as the state that epoch started from holds it.
    protected epoch = 0;
    protected agreed: AccountLeaf = emptyAccount();
    private links: ChainLink[] = [];
    private attempts: Attempt[] = [];
    // Transient refusals per witness for the attempts in flight: after a few, it waits for the next epoch.
    private transient = new Map<string, number>();
    private waitingFor: BuiltEntry[] = [];
    private lodgedWith = new Set<string>();
    private wants = 0;
    private retrying = false;
    public readonly account: string;

    public constructor(
        public readonly id: string,
        private readonly signer: SimKey | SimLog,
        protected readonly env: OwnerEnv,
        private readonly doubleSpend: DoubleSpend,
        private readonly rushRate: number,
    ) {
        this.account = signer instanceof SimLog ? signer.account : (personhoodAccountOf(signer.key) ?? "");
    }

    protected get world(): World<Msg> {
        return this.env.world;
    }

    private set(): WitnessSet | undefined {
        return this.env.observer.setOf(this.epoch);
    }

    public start(): void {
        this.plan(this.env.observer.latest());
        this.poll();
    }

    // A few entries over the epoch, some in the last seconds before its end (in flight at the boundary).
    protected plan(latest: Latest): void {
        if (latest.epoch >= this.env.lastEntryEpoch) {
            return;
        }
        const random = this.world.random;
        const end = latest.epochEnd;
        for (let count = 1 + random.int(3); count > 0; count--) {
            const at = random.chance(this.rushRate) ? end - random.between(0, 3000) : random.between(this.world.now, end - 3000);
            this.world.at(at, () => this.want());
        }
    }

    // A slow look at the latest close, so an owner waiting on nothing still sees the epoch move on.
    private poll(): void {
        this.world.at(this.world.now + this.world.random.between(20_000, 60_000), () => {
            this.sync();
            if (this.epoch <= this.env.lastEntryEpoch + 2) {
                this.poll();
            }
        });
    }

    protected want(): void {
        this.sync();
        this.wants += 1;
        this.next();
    }

    // Catches up with the latest close and starts what is due: for subclasses that keep their own list of what to write.
    protected wake(): void {
        this.sync();
        this.next();
    }

    // Starts the next entry if nothing is in flight and one is wanted.
    private next(): void {
        if (this.attempts.length > 0 || this.blocked()) {
            return;
        }
        const queued = this.waitingFor.shift();
        if (queued !== undefined) {
            this.begin([queued]);
            return;
        }
        const fresh = this.fresh();
        if (fresh !== undefined) {
            this.begin(fresh);
        }
    }

    // The new entries to ask for next, if one is wanted: one, or two at one height for a double spend.
    protected fresh(): BuiltEntry[] | undefined {
        if (this.wants === 0 || this.epoch >= this.env.lastEntryEpoch) {
            return undefined;
        }
        this.wants -= 1;
        // A split double spend is the colluders' attack: every entry is doubled. A racing owner doubles some.
        const doubled = this.doubleSpend === "split" || (this.doubleSpend === "race" && this.world.random.chance(0.6));
        return doubled ? [this.build(), this.build()] : [this.build()];
    }

    // Nothing new while the agreed state holds the account blocked, or holds a pending entry this owner is not asking for.
    private blocked(): boolean {
        return this.links.length === 0 && (this.agreed.blocked || (this.agreed.pending.length > 0 && this.waitingFor.length === 0));
    }

    // The head the next entry builds on, and for a log account the checkpoint size it was certified at.
    protected head(): { readonly id: string | undefined; readonly height: number; readonly anchorSize: number | undefined } {
        const last = this.links.at(-1);
        return last === undefined
            ? { id: this.agreed.head, height: this.agreed.height, anchorSize: this.agreed.anchor?.size }
            : { id: last.certificate.vote.entry, height: last.certificate.vote.height, anchorSize: last.certificate.vote.anchor?.size };
    }

    // Signs a record on the head: a key-chain entry, or a put at its type's key in the log, shown with a consistency
    // proof from the checkpoint the head was certified at.
    protected sign(record: ConsensusRecord): BuiltEntry {
        if (!(this.signer instanceof SimLog)) {
            return keyEntry(this.env.crypto, this.signer, record);
        }
        const put = this.signer.put(record, logKeyOf(record, this.env.ledger) ?? `${record["@type"]}/${timeRkey(this.world.random)}`, this.world.now);
        const shown = this.signer.proof(put.seq, this.head().anchorSize);
        // A rotation is shown under the key it replaces (its vouch); everything above it, under the new one.
        if (record["@type"] === "AuthorizeAction") {
            this.signer.use(record.checkpointKey);
        }
        return shown;
    }

    private build(): BuiltEntry {
        return this.sign(this.draw(recordBase(this.env.ledger, this.head().id, FEE)));
    }

    // The next random record on `base`: a transfer to another owner, or a burn.
    protected draw(base: RecordBase): ConsensusRecord {
        const random = this.world.random;
        const others = this.env.accounts.filter((account) => account !== this.account);
        return random.chance(0.7)
            ? { ...base, "@type": "MoneyTransfer", recipient: { "@id": random.pick(others) }, amount: amount(1 + random.int(200_000)) }
            : {
                  ...base,
                  "@type": "BurnAction",
                  object: { "@id": `${random.pick(this.env.registries)}/3/${"cd".repeat(31)}${random.int(256).toString(16).padStart(2, "0")}` },
                  registry: { "@id": random.pick(this.env.registries) },
                  amount: amount(1 + random.int(100_000)),
              };
    }

    private begin(built: readonly BuiltEntry[]): void {
        const height = this.head().height + 1;
        this.attempts = built.map((entry) => ({ built: entry, height, signed: new Map(), answered: new Set() }));
        this.transient = new Map();
        const members = (this.set()?.members ?? []).map((member) => member.witness);
        const [first, second] = this.attempts;
        if (first === undefined) {
            return;
        }
        if (second === undefined) {
            for (const witness of members) {
                this.request(first, witness);
            }
        } else {
            this.sendDouble(first, second, members);
        }
        this.retry();
    }

    // Two entries at one height from two places at once.
    private sendDouble(first: Attempt, second: Attempt, members: readonly string[]): void {
        const colluders = members.filter((witness) => this.env.colluders.includes(witness));
        const honest = members.filter((witness) => !colluders.includes(witness));
        const half = Math.ceil(honest.length / 2);
        for (const witness of colluders) {
            this.request(first, witness);
            this.request(second, witness);
        }
        honest.forEach((witness, at) => {
            this.request(at < half ? first : second, witness);
        });
        if (this.doubleSpend === "race") {
            this.world.at(this.world.now + this.world.random.between(0, 300), () => {
                honest.forEach((witness, at) => {
                    this.request(at < half ? second : first, witness);
                });
            });
        }
    }

    private request(attempt: Attempt, witness: string): void {
        this.world.send(this.id, witness, { kind: "certify", tag: attempt.built.id, request: { v: 1, ledger: this.env.ledger, epoch: this.epoch, entry: attempt.built.proof, chain: this.links.slice(-16) } });
    }

    // Asks again whoever has not answered for good, and lodges again with whoever has not acknowledged.
    private retry(): void {
        if (this.retrying) {
            return;
        }
        this.retrying = true;
        this.world.at(this.world.now + this.world.random.between(800, 2000), () => {
            this.retrying = false;
            this.sync();
            const members = (this.set()?.members ?? []).map((member) => member.witness);
            let pending = false;
            for (const attempt of this.attempts.filter((candidate) => candidate.certificate === undefined)) {
                for (const witness of members.filter((candidate) => !attempt.answered.has(candidate))) {
                    pending = true;
                    if (this.doubleSpend !== "split" || this.attempts.length === 1) {
                        this.request(attempt, witness);
                    }
                }
            }
            const unlodged = this.links.length === 0 ? [] : members.filter((witness) => !this.lodgedWith.has(witness));
            for (const witness of unlodged) {
                this.world.send(this.id, witness, { kind: "lodge", links: this.links.slice(-16) });
            }
            if (pending || unlodged.length > 0) {
                this.retry();
            }
        });
    }

    public async receive(from: string, msg: Msg): Promise<void> {
        if (msg.kind === "voted") {
            await this.onVoted(from, msg.tag, { vote: msg.vote, signature: msg.signature });
        } else if (msg.kind === "refused") {
            this.onRefused(from, msg.tag, msg.reason, msg.epoch);
        } else if (msg.kind === "lodged" && msg.epoch === this.epoch) {
            // Answered for good (taken, or refused for a reason asking again will not change): no more retries there.
            this.lodgedWith.add(from);
        }
    }

    private async onVoted(from: string, tag: string, signed: SignedVote): Promise<void> {
        const attempt = this.attempts.find((candidate) => candidate.built.id === tag);
        const set = this.set();
        if (attempt === undefined || set === undefined || signed.vote.entry !== tag || signed.vote.epoch !== this.epoch || attempt.certificate !== undefined) {
            return;
        }
        attempt.answered.add(from);
        attempt.signed.set(signed.signature.witness, signed);
        const id = voteId(signed.vote);
        const agreeing = [...attempt.signed.values()].filter((candidate) => voteId(candidate.vote) === id);
        const weight = agreeing.reduce((sum, candidate) => sum + (set.members.find((member) => member.witness === candidate.signature.witness)?.weight ?? 0), 0);
        if (weight < quorumOf(totalOf(set))) {
            return;
        }
        const certificate: Certificate = { vote: signed.vote, signatures: agreeing.map((candidate) => candidate.signature).toSorted((a, b) => (a.witness < b.witness ? -1 : 1)) };
        if (!(await checkCertificate(certificate, set, this.env.verify)).ok) {
            return;
        }
        attempt.certificate = certificate;
        this.certified(attempt, certificate);
    }

    private certified(attempt: Attempt, certificate: Certificate): void {
        this.env.observer.recordCertificate(this.id, certificate, this.world.now);
        if (certificate.vote.height !== this.head().height + 1) {
            // The rival of an entry already certified: its recipient lodges it too, wanting its payment.
            for (const member of this.set()?.members ?? []) {
                this.world.send(this.id, member.witness, { kind: "lodge", links: [...this.links.slice(0, -1), { certificate, entry: attempt.built.proof }].slice(-16) });
            }
            return;
        }
        this.links.push({ certificate, entry: attempt.built.proof });
        this.lodgedWith = new Set();
        const lodgeNow = (): void => {
            for (const member of this.set()?.members ?? []) {
                this.world.send(this.id, member.witness, { kind: "lodge", links: this.links.slice(-16) });
            }
        };
        if (this.world.random.chance(0.2)) {
            this.world.at(this.world.now + this.world.random.between(0, 4000), lodgeNow);
        } else {
            lodgeNow();
        }
        if (this.attempts.every((candidate) => candidate === attempt || candidate.certificate !== undefined || this.doubleSpend !== "split")) {
            this.attempts = [];
        }
        this.retry();
        this.next();
    }

    // A refusal of one of its entries, for subclasses that count them.
    protected noteRefusal(_entry: string, _reason: Refusal): void {}

    // Whether an entry not yet certified is still worth asking for in a new epoch; one the agreed state left pending
    // always is. Every entry is, unless a subclass says otherwise.
    protected stillWanted(_proof: EntryProof): boolean {
        return true;
    }

    private onRefused(from: string, tag: string, reason: Refusal, epoch: number): void {
        const attempt = this.attempts.find((candidate) => candidate.built.id === tag);
        if (attempt === undefined) {
            return;
        }
        this.noteRefusal(tag, reason);
        if (epoch > this.epoch) {
            this.sync();
        }
        const seen = (this.transient.get(from) ?? 0) + 1;
        this.transient.set(from, seen);
        if (!TRANSIENT.has(reason) || seen > 6) {
            attempt.answered.add(from);
        }
    }

    // Follows the latest close: drops what it applied, keeps a certificate it left pending to lodge late, and asks the new
    // epoch's witnesses again for what was not certified.
    private sync(): void {
        const latest = this.env.observer.latest();
        if (latest.epoch <= this.epoch) {
            return;
        }
        const agreed = accountOf(latest.state, this.account) ?? emptyAccount();
        const late = this.links.find(
            (link) =>
                link.certificate.vote.height === agreed.height + 1 && link.certificate.vote.epoch === latest.epoch - 1 && agreed.pending.some((pending) => pending.entry === link.certificate.vote.entry),
        );
        const redo = [...this.links.filter((link) => link !== late && link.certificate.vote.height > agreed.height).map((link) => link.entry), ...this.attempts.filter((attempt) => attempt.certificate === undefined).map((attempt) => attempt.built.proof)];
        const known = new Map([...this.links.map((link) => [link.certificate.vote.entry, link.entry] as const), ...this.attempts.map((attempt) => [attempt.built.id, attempt.built.proof] as const)]);
        this.epoch = latest.epoch;
        this.agreed = agreed;
        this.links = late === undefined ? [] : [late];
        this.lodgedWith = new Set();
        this.attempts = [];
        this.waitingFor = this.rebuildQueue(redo, known);
        this.plan(latest);
        this.next();
        this.retry();
    }

    // The entries still worth asking for, in chain order from the new head: an entry pending in the agreed state comes
    // first (the only one the witnesses take), and anything building on what was dropped is dropped too.
    private rebuildQueue(redo: readonly BuiltEntry["proof"][], known: ReadonlyMap<string, BuiltEntry["proof"]>): BuiltEntry[] {
        const ids = new Map([...known].map(([id, proof]) => [proof, id] as const));
        const out: BuiltEntry[] = [];
        let head = this.head().id;
        const pending = this.agreed.pending.map((entry) => entry.entry);
        const candidates = redo.map((proof) => ({ proof, id: ids.get(proof) ?? "" }));
        for (;;) {
            const children = candidates.filter((candidate) => previousOf(candidate.proof) === head);
            const child =
                children.find((candidate) => pending.includes(candidate.id)) ??
                (pending.length > 0 && head === this.agreed.head ? undefined : children.find((candidate) => this.stillWanted(candidate.proof)));
            if (child === undefined) {
                return out;
            }
            out.push(child);
            head = child.id;
        }
    }
}

// The entry an entry names as the one before it in its chain.
const previousOf = (proof: EntryProof): string | undefined => (proof.kind === "key" ? proof.key.record.previous : ConsensusRecordSchema.safeParse(proof.log.entry.record).data?.previous);

// A log author writing transfers and burns, that rotates its checkpoint key once, in epoch 1 or later, in the middle of
// its chain: the entries after the rotation are shown under the new key, in the same epoch as often as not.
export class AuthorNode extends OwnerNode {
    private rotated = false;

    public constructor(
        id: string,
        private readonly log: SimLog,
        env: OwnerEnv,
    ) {
        super(id, log, env, "none", 0.3);
    }

    protected override draw(base: RecordBase): ConsensusRecord {
        if (!this.rotated && this.epoch >= 1 && this.epoch < this.env.lastEntryEpoch && this.world.random.chance(0.5)) {
            this.rotated = true;
            return { ...base, "@type": "AuthorizeAction", checkpointKey: this.log.nextKey().key };
        }
        return super.draw(base);
    }
}
