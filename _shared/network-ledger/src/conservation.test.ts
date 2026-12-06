import { personhoodAccountOf } from "./codec.js";
import { computeClose, conservationAlarms } from "./compute.js";
import { draftInputs } from "./closing.js";
import { bodyKey, type ChainEntry, checkpointKeyFor, keyDigest, readEntry } from "./chain.js";
import { accountOf, genesisState, type LedgerState, supplyOf, witnessSetOf } from "./ledger.js";
import { type VerifiedReveal, verifyRevealInputs } from "./listing.js";
import type { ConsensusRecord } from "./records.js";
import { type Certificate, type Vote, voteId, type VoteSignature } from "./witness.js";
import { castVote, judge, knownHead, lodge, newWitnessState, signBatch, type WitnessState } from "./witness-node.js";
import { amount, type BuiltEntry, keyEntry, Random, recordBase, SimCrypto, simLedger, SimLog, T0, targetRkey } from "./simulation/kit.js";

/* P3 OVER RANDOM HISTORIES: whatever owners sign (overspends, short fees, double spends, burns, transfers to accounts
   that do not exist yet), whatever witnesses vote (from none Byzantine to a supermajority voting for anything), however
   requests and certificates are lost and whichever reveals a close lists, the close leaves no negative balance or
   reserve, raises no alarm, and its balances and reserves sum to the supply, which is issued − decayed − destroyed.
   Persons attested by the verifier's log draw income at every close, so issuance is in every history. */

const crypto = new SimCrypto();
const world = simLedger(crypto, 7, 4);
const verify = crypto.verify;
const verifiers = crypto.verifiers;
const accounts = world.owners.map((owner) => personhoodAccountOf(owner.key) ?? "");
const FEE = 100_000;
const EPOCH_MS = 3_600_000;

// A certificate with its entry, as a certify request carries the chain past the agreed head.
interface Link {
    readonly certificate: Certificate;
    readonly entry: BuiltEntry["proof"];
}

interface Run {
    readonly random: Random;
    readonly byzantine: ReadonlySet<string>;
    readonly states: WitnessState[];
    // Each owner's certified head this epoch (id and height), past the agreed head.
    readonly heads: Map<string, { readonly id: string | undefined; readonly height: number; readonly links: Link[] }>;
}

// A vote for anything, as a Byzantine witness casts it: the entry at the height after the head it names, unchecked.
const forceVote = async (state: WitnessState, proof: BuiltEntry["proof"]): Promise<void> => {
    const read = await readEntry(proof, world.ledger, state.agreed, verifiers);
    if (!read.ok || state.stopped) {
        return;
    }
    const entry: ChainEntry = read.entry;
    const head = knownHead(state, entry.account);
    const vote: Vote = { v: 1, kind: "vote", ledger: world.ledger, epoch: state.epoch, account: entry.account, height: head.height + 1, entry: entry.id };
    if (entry.record.previous !== undefined) {
        vote.previous = entry.record.previous;
    }
    const key = checkpointKeyFor(entry, head.checkpointKey);
    if (entry.position !== undefined && key !== undefined) {
        vote.anchor = { seq: entry.position.seq, size: entry.position.size, root: entry.position.root, key: keyDigest(key) };
    }
    state.open.push(vote);
    state.entries.set(bodyKey(entry.id, vote.anchor), entry.proof);
};

// Every witness that hears the request votes or refuses; votes for one entry worth a quorum make a certificate, lodged
// with whoever the network lets it reach.
const certify = async (run: Run, proof: BuiltEntry["proof"], chain: Link[]): Promise<Certificate | undefined> => {
    const signed = new Map<string, { vote: Vote; signatures: VoteSignature[] }>();
    for (const state of run.states.filter(() => run.random.chance(0.85))) {
        if (run.byzantine.has(state.self)) {
            await forceVote(state, proof);
        } else {
            const judgement = await judge(state, { v: 1, ledger: world.ledger, epoch: state.epoch, entry: proof, chain }, verifiers);
            if (judgement.ok) {
                castVote(state, judgement);
            }
        }
        const witness = world.witnesses.find((candidate) => candidate.id === state.self);
        for (const part of await signBatch(state, crypto.witnessSigner(witness?.key ?? crypto.keyOf("none")), 64)) {
            const id = voteId(part.vote);
            const known = signed.get(id) ?? { vote: part.vote, signatures: [] };
            known.signatures.push(part.signature);
            signed.set(id, known);
        }
    }
    const set = witnessSetOf(run.states[0]?.agreed ?? new Map(), run.states[0]?.epoch ?? 0);
    for (const { vote, signatures } of signed.values()) {
        const weight = signatures.reduce((sum, part) => sum + (set?.members.find((member) => member.witness === part.witness)?.weight ?? 0), 0);
        if (weight >= 6667) {
            const certificate: Certificate = { vote, signatures: signatures.toSorted((a, b) => (a.witness < b.witness ? -1 : 1)) };
            for (const state of run.states.filter(() => run.random.chance(0.7))) {
                await lodge(state, [...chain, { certificate, entry: proof }], verifiers);
            }
            return certificate;
        }
    }
    return undefined;
};

const randomRecord = (run: Run, owner: number, previous: string | undefined): ConsensusRecord => {
    const random = run.random;
    const fee = random.chance(0.9) ? FEE : random.int(FEE);
    const base = recordBase(world.ledger, previous, fee);
    if (random.chance(0.3)) {
        const registry = random.pick(world.witnesses).id;
        return { ...base, "@type": "BurnAction", object: { "@id": `${registry}/1/${"ef".repeat(32)}` }, registry: { "@id": registry }, amount: amount(1 + random.int(5_000_000)) };
    }
    const recipient = random.chance(0.1) ? (personhoodAccountOf(crypto.keyOf(`stranger-${String(random.int(5))}`).key) ?? "") : random.pick(accounts.filter((_, at) => at !== owner));
    return { ...base, "@type": "MoneyTransfer", recipient: { "@id": recipient }, amount: amount(1 + random.int(random.chance(0.15) ? 80_000_000 : 3_000_000)) };
};

const ownerActs = async (run: Run, S: LedgerState): Promise<void> => {
    const owner = run.random.int(world.owners.length);
    const key = world.owners[owner];
    const account = accounts[owner] ?? "";
    if (key === undefined) {
        return;
    }
    const agreed = accountOf(S, account);
    const head = run.heads.get(account) ?? { id: agreed?.head, height: agreed?.height ?? 0, links: [] };
    const pending = agreed?.pending[0]?.entry;
    // Now and then the owner signs two entries on one head (from two places at once).
    const twins = run.random.chance(0.2) ? 2 : 1;
    for (let copy = 0; copy < twins; copy++) {
        const built = keyEntry(crypto, key, randomRecord(run, owner, head.links.length === 0 && pending !== undefined && run.random.chance(0.5) ? agreed?.head : head.id));
        const certificate = await certify(run, built.proof, head.links);
        if (certificate !== undefined && certificate.vote.height === head.height + 1) {
            run.heads.set(account, { id: built.id, height: head.height + 1, links: [...head.links, { certificate, entry: built.proof }].slice(-16) });
            return;
        }
    }
};

// The verifier attests the first owners in `person`, so they count and draw income.
const attest = async (run: Run, log: SimLog): Promise<void> => {
    let previous: string | undefined;
    let size: number | undefined;
    const links: Link[] = [];
    for (const [at, key] of world.owners.slice(0, 2).entries()) {
        const tag = `${String(at + 1)}`.padStart(64, "a");
        const record: ConsensusRecord = {
            ...recordBase(world.ledger, previous),
            "@type": "PersonhoodAttestation",
            era: 0,
            ns: "person",
            tag,
            holder: key.key,
            verifier: { "@id": world.verifier },
            method: "in-person",
            assurance: "high",
            notBefore: 0,
            notAfter: 730,
        };
        const entry = log.put(record, `PersonhoodAttestation/${targetRkey(`0/person/${tag}`)}`, T0);
        const shown = log.proof(entry.seq, size);
        const certificate = await certify({ ...run, byzantine: new Set(), random: new Random(1) }, shown.proof, links);
        if (certificate === undefined) {
            return;
        }
        links.push({ certificate, entry: shown.proof });
        previous = shown.id;
        size = shown.size;
    }
};

const ZERO = "0".repeat(64);

// Every witness's reveal inputs, verified as a close would, and a random listing of them worth a quorum.
const listing = async (run: Run, S: LedgerState, epoch: number): Promise<VerifiedReveal[]> => {
    const ctx = { ledger: world.ledger, epoch, epochEnd: T0 + EPOCH_MS * (epoch + 1) };
    const out: VerifiedReveal[] = [];
    for (const state of run.states) {
        state.stopped = true;
        const witness = world.witnesses.find((candidate) => candidate.id === state.self);
        await signBatch(state, crypto.witnessSigner(witness?.key ?? crypto.keyOf("none")), 64);
        const { inputs } = draftInputs(state, new Date(ctx.epochEnd).toISOString(), ZERO);
        const checked = await verifyRevealInputs(S, ctx, inputs, 10_000 / 7, verify);
        if (!checked.ok) {
            throw new Error(`${state.self}'s own inputs do not verify: ${checked.reason}`);
        }
        out.push(checked.value);
    }
    // Any five of the seven reveals are worth a quorum; sometimes all are listed.
    const shuffled = out.toSorted(() => run.random.next() - 0.5);
    return run.random.chance(0.3) ? shuffled : shuffled.slice(0, 5);
};

interface Outcome {
    readonly problems: string[];
    applied: number;
    noops: number;
    held: number;
}

// What went wrong in one history (nothing, when P3 holds), and how much it did.
const history = async (seed: number): Promise<Outcome> => {
    const random = new Random(seed);
    // Most histories have a few Byzantine witnesses; some a supermajority, which P3 must survive too.
    const share = random.chance(0.3) ? 0.75 : 0.15;
    const byzantine = new Set(world.witnesses.filter(() => random.chance(share)).map((witness) => witness.id));
    const outcome: Outcome = { problems: [], applied: 0, noops: 0, held: 0 };
    const problems = outcome.problems;
    let S: LedgerState = genesisState(world.genesis);
    const log = new SimLog(crypto, "verifier.sim");
    for (let epoch = 0; epoch < 4; epoch++) {
        const states = world.witnesses.map((witness) => newWitnessState(world.ledger, witness.id, epoch, S));
        const run: Run = { random, byzantine, states, heads: new Map() };
        if (epoch === 0) {
            await attest(run, log);
        }
        for (let actions = 4 + random.int(10); actions > 0; actions--) {
            await ownerActs(run, S);
        }
        const listed = await listing(run, S, epoch);
        const ctx = { ledger: world.ledger, epoch, epochEnd: T0 + EPOCH_MS * (epoch + 1) };
        const result = computeClose(S, ctx, listed);
        for (const alarm of [...result.alarms, ...conservationAlarms(result.state)]) {
            problems.push(`seed ${String(seed)} close ${String(epoch)}: ${alarm}`);
        }
        // The same listing in another order is the same close.
        if (computeClose(S, ctx, listed.toReversed()).root !== result.root) {
            problems.push(`seed ${String(seed)} close ${String(epoch)}: the listing's order changed the root`);
        }
        outcome.applied += result.applied.filter((applied) => applied.valid).length;
        outcome.noops += result.applied.filter((applied) => !applied.valid).length;
        outcome.held += [...result.state.values()].filter((leaf) => leaf.kind === "account" && leaf.held > 0).length;
        S = result.state;
    }
    if (BigInt(supplyOf(S).issued) <= BigInt(supplyOf(genesisState(world.genesis)).issued)) {
        problems.push(`seed ${String(seed)}: no income was issued`);
    }
    return outcome;
};

describe("P3 over random histories", () => {
    for (let chunk = 0; chunk < 6; chunk++) {
        it(`conserves the supply and keeps every balance non-negative, histories ${String(chunk * 25 + 1)}–${String(chunk * 25 + 25)}`, async () => {
            const total: Outcome = { problems: [], applied: 0, noops: 0, held: 0 };
            for (let seed = chunk * 25 + 1; seed <= chunk * 25 + 25; seed++) {
                const outcome = await history(seed);
                total.problems.push(...outcome.problems);
                total.applied += outcome.applied;
                total.noops += outcome.noops;
                total.held += outcome.held;
            }
            expect(total.problems).toEqual([]);
            // The histories did something: entries applied, reserves held, and certified no-ops where a supermajority lied.
            expect({ applied: total.applied > 100, held: total.held > 0, noops: total.noops > 0, counts: [total.applied, total.held, total.noops] }).toMatchObject({ applied: true, held: true, noops: true });
        }, 60_000); // allow(timing-hazards): 100 closes per batch took up to 27 seconds on a shared CI runner.
    }
});
