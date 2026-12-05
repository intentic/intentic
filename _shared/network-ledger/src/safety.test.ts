import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalBytes, concatBytes, utf8 } from "@intentic/network-protocol";
import { BALANCE_MAX, WEIGHT_TOTAL } from "./amounts.js";
import { bodyKey, type ChainEntry, type EntryVerifiers, keyDigest, readEntry } from "./chain.js";
import { checkCloseCertificate, closeValueId, type CloseValue, type Evidence, type Reveal } from "./close.js";
import { draftInputs, judgeValue, missingFor, newCloseJudge, noteCommit, noteInputs, proposeValue, revealAndCommit, type Revealed } from "./closing.js";
import { HSIG_SIG_BYTES, niOf, personhoodAccountOf, toBase64Url, type HsigPublicKey, type HsigSig } from "./codec.js";
import { closeValueOf, computeClose, conservationAlarms } from "./compute.js";
import type { EntryProof } from "./entries.js";
import { GenesisSchema } from "./params.js";
import { checkEvidence } from "./evidence.js";
import { accountOf, candidateOf, checkpointKeyOf, genesisState, type LedgerState, proposalOf, rulesOf, supplyOf, witnessSetOf } from "./ledger.js";
import { verifyLightProof } from "./light.js";
import { type CloseContext, type VerifiedReveal, verifyRevealInputs } from "./listing.js";
import type { ConsensusRecord } from "./records.js";
import { type HsigVerifier, OPERATOR_DOMAIN, operatorConsent } from "./signing.js";
import { type Leaf, leafKeys, proveState, stateRoot } from "./state.js";
import { nextSet } from "./weights.js";
import { attachBatch, castVote, judge, keepEvidence, knownHead, lodge, newWitnessState, sealBatch, signBatch, type WitnessState } from "./witness-node.js";
import { type Certificate, checkCertificate, type Vote, voteId, type VoteSignature } from "./witness.js";
import { amount, keyEntry, recordBase, SimCrypto, type SimKey, simLedger, SimLog, T0, targetRkey } from "./simulation/kit.js";

/* REGRESSIONS FOR THE SAFETY REVIEW: one test per finding, each failing on the code before its fix. Most run the real
   pipeline (witnesses judge, vote, batch and lodge; reveals are verified and listed; the close is computed), on states
   built from the simulation's genesis. */

const crypto = new SimCrypto();
const world = simLedger(crypto, 7, 4);
const FEE = 100_000;
const EPOCH_MS = 3_600_000;
const hex = (n: number): string => n.toString(16).padStart(64, "0");
const accountOfKey = (key: SimKey): string => personhoodAccountOf(key.key) ?? "";
const payeeOf = (at: number): string => accountOfKey(world.owners[at] ?? crypto.keyOf("none"));

// The simulation's signatures are 32 bytes, too short for a record's `operatorSig` (an hsig/1 signature's 4,691 bytes):
// operator keys made here sign with a stand-in of the full length, which this file's verifier also accepts.
const longSecrets = new Map<string, string>();
const longSig = (secret: string, domain: string, message: Uint8Array): HsigSig => {
    const seed = sha256(concatBytes(utf8(`${secret}\n${domain}\n`), message));
    const out = new Uint8Array(HSIG_SIG_BYTES);
    for (let at = 0, block = 0; at < out.length; at += 32, block++) {
        out.set(sha256(concatBytes(seed, Uint8Array.of(block & 255, block >> 8))).subarray(0, Math.min(32, out.length - at)), at);
    }
    return { hsig: toBase64Url(out) };
};
const operatorKey = (name: string): SimKey => {
    const key = crypto.keyOf(name);
    longSecrets.set(key.key.hsig, key.secret);
    return key;
};
const verify: HsigVerifier = (domain, message, key, sig) => {
    const secret = longSecrets.get(key.hsig);
    return secret !== undefined && sig.hsig.length > 64 ? longSig(secret, domain, message).hsig === sig.hsig : crypto.verify(domain, message, key, sig);
};
const verifiers = { verify, checkpoint: crypto.checkpoint };
const signerOf = (witness: string) => crypto.witnessSigner(world.witnesses.find((entry) => entry.id === witness)?.key ?? crypto.keyOf("none"));

// Every witness state of an epoch votes for the entry (those that allow it), and the votes make a certificate.
const certify = async (states: readonly WitnessState[], proof: EntryProof): Promise<Certificate> => {
    const parts: { vote: Vote; signature: VoteSignature }[] = [];
    const refusals: string[] = [];
    for (const state of states) {
        const judgement = await judge(state, { v: 1, ledger: world.ledger, epoch: state.epoch, entry: proof, chain: [] }, verifiers);
        if (!judgement.ok) {
            refusals.push(judgement.reason);
            continue;
        }
        castVote(state, judgement);
        parts.push(...(await signBatch(state, signerOf(state.self), 4096)));
    }
    const [first] = parts;
    if (first === undefined || parts.length < 5) {
        throw new Error(`no certificate: ${refusals.join(", ")}`);
    }
    return { vote: first.vote, signatures: parts.map((part) => part.signature).toSorted((a, b) => (a.witness < b.witness ? -1 : 1)) };
};

interface Closed {
    readonly state: LedgerState;
    readonly value: CloseValue;
    readonly revealed: readonly Revealed[];
    readonly ctx: CloseContext;
}

// The close of `epoch` from S, every witness revealing; the honest proposer's value, judged valid.
const closeEpoch = async (S: LedgerState, states: readonly WitnessState[], epoch: number, previous: string | undefined): Promise<Closed> => {
    const epochEnd = T0 + EPOCH_MS * (epoch + 1);
    const ctx: CloseContext = previous === undefined ? { ledger: world.ledger, epoch, epochEnd } : { ledger: world.ledger, epoch, epochEnd, previous };
    const revealed: Revealed[] = [];
    for (const [at, state] of states.entries()) {
        state.stopped = true;
        revealed.push(await revealAndCommit(state, ctx, new Date(epochEnd + at * 1000).toISOString(), "11".repeat(32), signerOf(state.self), verify));
    }
    const judgeOf = newCloseJudge(S, ctx, verify);
    for (const item of revealed) {
        if (item.commit.statement.kind === "commit") {
            noteCommit(judgeOf, item.commit.statement);
        }
        await noteInputs(judgeOf, item.inputs);
    }
    const value = proposeValue(judgeOf);
    if (value === undefined || judgeValue(judgeOf, value) !== true) {
        throw new Error("no valid value");
    }
    const result = judgeOf.values.get(closeValueId(value))?.result;
    if (result === undefined) {
        throw new Error("no result");
    }
    expect(result.alarms).toEqual([]);
    return { state: result.state, value, revealed, ctx };
};

// A run of closes: each epoch certifies the entries handed in (one per account), lodges them, and closes.
class Ledger {
    public S: LedgerState;
    public epoch = 0;
    public previous: string | undefined;
    public constructor(S: LedgerState = genesisState(world.genesis)) {
        this.S = S;
    }
    public async close(proofs: readonly EntryProof[]): Promise<Closed> {
        const states = world.witnesses.map((entry) => newWitnessState(world.ledger, entry.id, this.epoch, this.S));
        for (const proof of proofs) {
            const certificate = await certify(states, proof);
            for (const state of states) {
                await lodge(state, [{ certificate, entry: proof }], verifiers);
            }
        }
        const closed = await closeEpoch(this.S, states, this.epoch, this.previous);
        this.S = closed.state;
        this.previous = closeValueId(closed.value);
        this.epoch += 1;
        return closed;
    }
}

// A log author putting consensus-tier records, each shown with a consistency proof from the last one certified.
class Author {
    public readonly log: SimLog;
    private shown: number | undefined;
    private head: string | undefined;
    public constructor(address: string) {
        this.log = new SimLog(crypto, address);
    }
    public get account(): string {
        return this.log.account;
    }
    public put(record: (base: ReturnType<typeof recordBase>) => ConsensusRecord, key: string): EntryProof {
        const entry = this.log.put(record(recordBase(world.ledger, this.head)), key, T0);
        const shown = this.log.proof(entry.seq, this.shown);
        this.shown = shown.size;
        this.head = shown.id;
        return shown.proof;
    }
    // Its registration (its first key), or a rotation to `key`: shown under the key in force, then signing with `key`.
    public authorize(key: SimKey = this.log.key): EntryProof {
        const proof = this.put((base) => ({ ...base, fee: FEE, "@type": "AuthorizeAction", checkpointKey: key.key }), `AuthorizeAction/${targetRkey(world.ledger)}`);
        this.log.use(key.key);
        return proof;
    }
}

const verifierAuthor = (): Author => new Author("verifier.sim");
const attestation = (verifier: Author, holder: SimKey, ns: string, tag: string, assurance: "low" | "substantial" | "high"): EntryProof =>
    verifier.put(
        (base) => ({
            ...base,
            "@type": "PersonhoodAttestation",
            era: 0,
            ns,
            tag,
            holder: holder.key,
            verifier: { "@id": world.verifier },
            method: "eid",
            assurance,
            notBefore: 0,
            notAfter: 730,
        }),
        `PersonhoodAttestation/${targetRkey(`0/${ns}/${tag}`)}`,
    );

// S with leaves changed, its supply raised by what the changed balances and reserves add (so S itself conserves).
const withLeaves = (S: LedgerState, leaves: readonly [string, Leaf][]): Map<string, Leaf> => {
    const next = new Map(S);
    let added = 0n;
    for (const [key, leaf] of leaves) {
        const before = S.get(key);
        const worth = (item: Leaf | undefined): bigint => (item?.kind === "account" ? BigInt(item.balance) + BigInt(item.held) : 0n);
        added += worth(leaf) - worth(before);
        next.set(key, leaf);
    }
    const supply = supplyOf(S);
    next.set(leafKeys.supply(), { ...supply, issued: String(BigInt(supply.issued) + added), supply: String(BigInt(supply.supply) + added) });
    return next;
};

describe("certification", () => {
    it("never casts two votes at one height when two requests were judged before either was cast", async () => {
        const state = newWitnessState(world.ledger, world.witnesses[0]?.id ?? "", 0, genesisState(world.genesis));
        const owner = world.owners[0] ?? crypto.keyOf("none");
        const transfer = (to: number) =>
            keyEntry(crypto, owner, { ...recordBase(world.ledger, undefined, FEE), "@type": "MoneyTransfer", recipient: { "@id": accountOfKey(world.owners[to] ?? owner) }, amount: amount(1) });
        // A host judging requests concurrently: both judgements are taken before either vote is recorded.
        const first = await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: transfer(1).proof, chain: [] }, verifiers);
        const second = await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: transfer(2).proof, chain: [] }, verifiers);
        if (!first.ok || !second.ok) {
            throw new Error("both are valid on their own");
        }
        expect(castVote(state, first)?.vote.entry).toBe(first.entry.id);
        expect(castVote(state, second)).toBeUndefined();
        expect(state.open.map((vote) => vote.entry)).toEqual([first.entry.id]);
        // The same judgement cast again is the vote already cast.
        expect(castVote(state, first)?.vote.entry).toBe(first.entry.id);
    });

    it("attaches a signed batch only as the next of the chain over the votes open", async () => {
        const state = newWitnessState(world.ledger, world.witnesses[0]?.id ?? "", 0, genesisState(world.genesis));
        const owner = world.owners[0] ?? crypto.keyOf("none");
        const burn = keyEntry(crypto, owner, { ...recordBase(world.ledger, undefined, FEE), "@type": "BurnAction", object: { "@id": `inp://w0.sim/1/${hex(3)}` }, registry: { "@id": "inp://w0.sim" }, amount: amount(5) });
        const judgement = await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: burn.proof, chain: [] }, verifiers);
        if (!judgement.ok) {
            throw new Error(judgement.reason);
        }
        castVote(state, judgement);
        // Two seals overlapping in a host: both sign batch 0 over the same open votes.
        const header = sealBatch(state, 64);
        if (header === undefined) {
            throw new Error("nothing to seal");
        }
        const sig = await signerOf(state.self)("ledger.batch", header);
        expect(attachBatch(state, header, sig)).toHaveLength(1);
        expect(attachBatch(state, header, sig)).toEqual([]);
        expect(state.batches.map((batch) => batch.batch.header.number)).toEqual([0]);
    });

    it("keeps no evidence its close would refuse, so its own reveal still verifies", async () => {
        const S = genesisState(world.genesis);
        const state = newWitnessState(world.ledger, world.witnesses[0]?.id ?? "", 1, S);
        const witness = world.witnesses[1];
        if (witness === undefined) {
            throw new Error("no witness");
        }
        // Two prevotes of epoch 5's close: true evidence, about an epoch the close of 1 does not take.
        const prevote = (value: string | null) => ({ v: 1 as const, kind: "prevote" as const, ledger: world.ledger, epoch: 5, round: 0, witness: witness.id, value });
        const sign = async (said: ReturnType<typeof prevote>) => ({ statement: said, sig: await crypto.witnessSigner(witness.key)("ledger.close", said) });
        const stale: Evidence = { kind: "double-close", ledger: world.ledger, witness: witness.id, first: await sign(prevote(null)), second: await sign(prevote(hex(1))) };
        expect(keepEvidence(state, stale)).toBe(false);
        state.stopped = true;
        const ctx: CloseContext = { ledger: world.ledger, epoch: 1, epochEnd: T0 + 2 * EPOCH_MS };
        const revealed = await revealAndCommit(state, ctx, new Date(ctx.epochEnd).toISOString(), hex(0), signerOf(state.self), verify);
        expect(revealed.reveal.statement.kind === "reveal" ? revealed.reveal.statement.evidence : undefined).toEqual([]);
    });
});

describe("evidence", () => {
    it("does not convict a witness on two copies of one vote", async () => {
        const state = newWitnessState(world.ledger, world.witnesses[0]?.id ?? "", 0, genesisState(world.genesis));
        const owner = world.owners[0] ?? crypto.keyOf("none");
        const burn = keyEntry(crypto, owner, { ...recordBase(world.ledger, undefined, FEE), "@type": "BurnAction", object: { "@id": `inp://w0.sim/1/${hex(3)}` }, registry: { "@id": "inp://w0.sim" }, amount: amount(5) });
        const judgement = await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: burn.proof, chain: [] }, verifiers);
        if (!judgement.ok) {
            throw new Error(judgement.reason);
        }
        castVote(state, judgement);
        const [signed] = await signBatch(state, signerOf(state.self), 64);
        if (signed === undefined) {
            throw new Error("no vote");
        }
        // Built by hand, never parsed: the schema's refinement (different entries) is not there to stop it.
        const copies: Evidence = { kind: "double-vote", ledger: world.ledger, witness: state.self, first: signed, second: signed };
        const S = genesisState(world.genesis);
        expect((await checkEvidence(copies, world.ledger, (epoch) => witnessSetOf(S, epoch), verify)).ok).toBe(false);
    });
});

describe("quorum counting", () => {
    const S = genesisState(world.genesis);
    const set = witnessSetOf(S, 0);
    if (set === undefined) {
        throw new Error("no set");
    }

    it("counts each signer of a certificate once", async () => {
        const state = newWitnessState(world.ledger, world.witnesses[0]?.id ?? "", 0, S);
        const owner = world.owners[0] ?? crypto.keyOf("none");
        const burn = keyEntry(crypto, owner, { ...recordBase(world.ledger, undefined, FEE), "@type": "BurnAction", object: { "@id": `inp://w0.sim/1/${hex(3)}` }, registry: { "@id": "inp://w0.sim" }, amount: amount(5) });
        const judgement = await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: burn.proof, chain: [] }, verifiers);
        if (!judgement.ok) {
            throw new Error(judgement.reason);
        }
        castVote(state, judgement);
        const [signed] = await signBatch(state, signerOf(state.self), 64);
        if (signed === undefined) {
            throw new Error("no vote");
        }
        // One witness's signature five times over: 5/7 of the weight if counted per part.
        const repeated: Certificate = { vote: signed.vote, signatures: Array.from({ length: 5 }, () => signed.signature) };
        expect((await checkCertificate(repeated, set, verify)).ok).toBe(false);
    });

    it("counts each precommit of a close certificate once", async () => {
        const value: CloseValue = { v: 1, kind: "close", ledger: world.ledger, epoch: 0, reveals: [{ witness: world.witnesses[0]?.id ?? "", digest: hex(1) }], state: hex(2), closedAt: "2027-01-01T01:00:00.000Z" };
        const witness = world.witnesses[0];
        if (witness === undefined) {
            throw new Error("no witness");
        }
        const precommit = { v: 1 as const, kind: "precommit" as const, ledger: world.ledger, epoch: 0, round: 0, witness: witness.id, value: closeValueId(value) };
        const part = { witness: witness.id, sig: await crypto.witnessSigner(witness.key)("ledger.close", precommit) };
        expect((await checkCloseCertificate({ value, round: 0, precommits: Array.from({ length: 5 }, () => part) }, set, verify)).ok).toBe(false);
    });

    it("refuses a close value that lists one reveal twice", async () => {
        const ledger = new Ledger();
        const states = world.witnesses.map((entry) => newWitnessState(world.ledger, entry.id, 0, ledger.S));
        const closed = await closeEpoch(ledger.S, states, 0, undefined);
        const judgeOf = newCloseJudge(ledger.S, closed.ctx, verify);
        const listed: VerifiedReveal[] = [];
        for (const item of closed.revealed) {
            if (item.commit.statement.kind === "commit") {
                noteCommit(judgeOf, item.commit.statement);
            }
            const verified = await noteInputs(judgeOf, item.inputs);
            if (verified !== undefined) {
                listed.push(verified);
            }
        }
        // Three reveals (3/7 of the weight), each listed twice: a quorum only if a witness counts twice.
        const three = listed.slice(0, 3);
        const doubled = [...three, ...three];
        const value = closeValueOf(closed.ctx, doubled, computeClose(ledger.S, closed.ctx, doubled).root);
        expect(judgeValue(judgeOf, value)).toBe(false);
    });
});

describe("the light client", () => {
    it("refuses a close certificate of another ledger signed by the same witnesses", async () => {
        // The same witness keys run a second ledger (here one whose entry fee differs).
        const other = simLedger(crypto, 7, 4, { entryFee: 1 });
        expect(other.ledger).not.toBe(world.ledger);
        const theirs = genesisState(other.genesis);
        const owner = accountOfKey(other.owners[0] ?? crypto.keyOf("none"));
        const value: CloseValue = { v: 1, kind: "close", ledger: other.ledger, epoch: 0, reveals: [{ witness: world.witnesses[0]?.id ?? "", digest: hex(1) }], state: stateRoot(theirs), closedAt: "2027-01-01T01:00:00.000Z" };
        const precommits = [];
        for (const witness of world.witnesses) {
            const said = { v: 1 as const, kind: "precommit" as const, ledger: other.ledger, epoch: 0, round: 0, witness: witness.id, value: closeValueId(value) };
            precommits.push({ witness: witness.id, sig: await crypto.witnessSigner(witness.key)("ledger.close", said) });
        }
        const set = witnessSetOf(genesisState(world.genesis), 0);
        if (set === undefined) {
            throw new Error("no set");
        }
        const proof = { close: { value, round: 0, precommits }, proofs: [proveState(theirs, leafKeys.account(owner))] };
        expect((await verifyLightProof(proof, other.ledger, set, verify)).ok).toBe(true);
        expect((await verifyLightProof(proof, world.ledger, set, verify)).ok).toBe(false);
    });
});

describe("genesis", () => {
    it("refuses two allocations to one account, which could add up past the balance cap", () => {
        const account = world.genesis.allocations[0]?.account ?? "";
        const doubled = { ...world.genesis, allocations: [{ account, amount: BALANCE_MAX }, { account, amount: BALANCE_MAX }] };
        expect(GenesisSchema.safeParse(world.genesis).success).toBe(true);
        expect(GenesisSchema.safeParse(doubled).success).toBe(false);
    });
});

describe("conservation at the balance cap", () => {
    it("destroys exactly what a credit carries past the cap", async () => {
        const recipient = accountOfKey(crypto.keyOf("rich"));
        // A balance of 2^53 − 2 and a credit of 3: the true sum, 2^53 + 1, is no Number.
        const S = withLeaves(genesisState(world.genesis), [[leafKeys.account(recipient), { kind: "account", height: 0, balance: BALANCE_MAX - 1, held: 0, pending: [], blocked: false, persons: [] }]]);
        const owner = world.owners[0] ?? crypto.keyOf("none");
        const transfer = keyEntry(crypto, owner, { ...recordBase(world.ledger, undefined, FEE), "@type": "MoneyTransfer", recipient: { "@id": recipient }, amount: amount(3) });
        const closed = await new Ledger(S).close([transfer.proof]);
        expect(conservationAlarms(closed.state)).toEqual([]);
        expect(BigInt(supplyOf(closed.state).destroyed) - BigInt(supplyOf(S).destroyed)).toBe(BigInt(FEE) + 2n);
    });

    it("caps a reserve released into a balance the last close's income raised", async () => {
        const account = accountOfKey(crypto.keyOf("rich-held"));
        // A pending entry nobody certifies: its reserve returns to a balance already near the cap.
        const S = withLeaves(genesisState(world.genesis), [
            [leafKeys.account(account), { kind: "account", height: 0, balance: BALANCE_MAX - 2, held: 4, pending: [{ height: 1, entry: hex(9), debit: 4 }], blocked: false, persons: [] }],
        ]);
        const closed = await new Ledger(S).close([]);
        expect(conservationAlarms(closed.state)).toEqual([]);
        expect(accountOf(closed.state, account)?.held).toBe(0);
    });
});

describe("the set carried to e + 2", () => {
    it("keeps the operator cap when it shares out a jailed member's weight", () => {
        const S = new Map(genesisState(world.genesis));
        // Eleven members of eleven operators: nine at the cap (1,000) and two at 500.
        const members = Array.from({ length: 11 }, (_, at) => ({ witness: `inp://m${String(at)}.sim`, weight: at < 9 ? 1000 : 500, key: crypto.keyOf(`m${String(at)}`).key }));
        S.set(leafKeys.set(1), { kind: "set", members });
        for (const [at, member] of members.entries()) {
            S.set(leafKeys.candidate(member.witness), { kind: "candidate", key: member.key, operator: accountOfKey(crypto.keyOf(`op-${String(at)}`)), active: true, score: 500 });
        }
        const jailed = S.get(leafKeys.candidate("inp://m10.sim"));
        if (jailed?.kind === "candidate") {
            S.set(leafKeys.candidate("inp://m10.sim"), { ...jailed, jailedUntil: 9 });
        }
        const next = nextSet(S, rulesOf(S).params, 0, new Set(), witnessSetOf(S, 1));
        expect(next?.members).toHaveLength(10);
        expect(next?.members.reduce((sum, member) => sum + member.weight, 0)).toBe(WEIGHT_TOTAL);
        // Ten operators: the cap is max(10%, 1/10) = 1,000.
        expect(Math.max(...(next?.members.map((member) => member.weight) ?? []))).toBeLessThanOrEqual(1000);
    });
});

describe("deterministic closes (P2)", () => {
    it("refuses a reveal served without the body of an entry it voted for", async () => {
        const S = genesisState(world.genesis);
        const states = world.witnesses.map((entry) => newWitnessState(world.ledger, entry.id, 0, S));
        const owner = world.owners[0] ?? crypto.keyOf("none");
        const burn = keyEntry(crypto, owner, { ...recordBase(world.ledger, undefined, FEE), "@type": "BurnAction", object: { "@id": `inp://w0.sim/1/${hex(3)}` }, registry: { "@id": "inp://w0.sim" }, amount: amount(5) });
        // Only one witness votes: the entry is held from its vote alone, if the body is there.
        const [state] = states;
        if (state === undefined) {
            throw new Error("no witness");
        }
        const judgement = await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: burn.proof, chain: [] }, verifiers);
        if (!judgement.ok) {
            throw new Error(judgement.reason);
        }
        castVote(state, judgement);
        await signBatch(state, signerOf(state.self), 64);
        state.stopped = true;
        const ctx: CloseContext = { ledger: world.ledger, epoch: 0, epochEnd: T0 + EPOCH_MS };
        const revealed = await revealAndCommit(state, ctx, new Date(ctx.epochEnd).toISOString(), hex(0), signerOf(state.self), verify);
        // The same signed reveal, served to another node without the body: same digest, same commitments.
        const stripped = { ...revealed.inputs, entries: [] };
        const weight = witnessSetOf(S, 0)?.members.find((member) => member.witness === state.self)?.weight ?? 0;
        expect((await verifyRevealInputs(S, ctx, stripped, weight, verify)).ok).toBe(false);
        expect((await verifyRevealInputs(S, ctx, revealed.inputs, weight, verify)).ok).toBe(true);
    });

    it("keeps the same anchor whichever order a reveal serves two certificates of one entry in", async () => {
        const author = new Author("anchors.sim");
        const record = (base: ReturnType<typeof recordBase>): ConsensusRecord => ({
            ...base,
            "@type": "BurnAction",
            object: { "@id": `inp://w0.sim/1/${hex(3)}` },
            registry: { "@id": "inp://w0.sim" },
            amount: amount(1),
            fee: FEE,
        });
        const entry = author.log.put(record(recordBase(world.ledger, undefined)), "BurnAction/aaaaaaaaaaaaa", T0);
        const early = author.log.proof(entry.seq, undefined);
        author.log.put(record(recordBase(world.ledger, undefined)), "BurnAction/aaaaaaaaaaaab", T0);
        const late = author.log.proof(entry.seq, undefined);
        const genesis = genesisState(world.genesis);
        const read = await readEntry(late.proof, world.ledger, genesis, verifiers);
        const readEarly = await readEntry(early.proof, world.ledger, genesis, verifiers);
        if (!read.ok || !readEarly.ok || read.entry.position === undefined || readEarly.entry.position === undefined) {
            throw new Error("unreadable");
        }
        // The account was left one entry pending (shown in the early checkpoint); a late certificate of epoch 0 and a
        // new one of epoch 1 both certify it, under the two checkpoints it was shown in.
        const S = withLeaves(genesis, [
            [leafKeys.account(author.account), { kind: "account", height: 0, balance: FEE + 1, held: FEE + 1, pending: [{ height: 1, entry: read.entry.id, debit: FEE + 1 }], blocked: false, persons: [] }],
            [leafKeys.checkpointKey(author.account), { kind: "checkpoint-key", key: author.log.key.key, height: 0 }],
        ]);
        const voteAt = (epoch: number, position: { seq: number; size: number; root: string }): Vote => ({
            v: 1,
            kind: "vote",
            ledger: world.ledger,
            epoch,
            account: author.account,
            height: 1,
            entry: read.entry.id,
            anchor: { ...position, key: keyDigest(author.log.key.key) },
        });
        const certified = [voteAt(0, readEarly.entry.position), voteAt(1, read.entry.position)].map((vote) => ({ vote, voteId: voteId(vote), signers: world.witnesses.map((witness) => witness.id) }));
        const set = witnessSetOf(S, 1);
        const reveal = (certificates: typeof certified): VerifiedReveal[] =>
            (set?.members ?? []).map((member) => ({
                witness: member.witness,
                weight: member.weight,
                reveal: { v: 1, kind: "reveal", ledger: world.ledger, epoch: 1, witness: member.witness, salt: hex(0), batches: 0, certificates: { count: 2, root: hex(0) }, state: hex(0), evidence: [], at: "2027-01-01T02:00:00.000Z" } satisfies Reveal,
                digest: hex(1),
                votes: [],
                certificates,
                entries: [read.entry, readEarly.entry],
                evidence: [],
                named: new Set([read.entry.id]),
            }));
        const ctx: CloseContext = { ledger: world.ledger, epoch: 1, epochEnd: T0 + 2 * EPOCH_MS };
        const one = computeClose(S, ctx, reveal(certified));
        const other = computeClose(S, ctx, reveal(certified.toReversed()));
        expect(one.applied.map((applied) => applied.entry.id)).toEqual([read.entry.id]);
        expect(other.root).toBe(one.root);
    });

    it("waits, instead of refusing for good, for a sound copy of a reveal and for its commit", async () => {
        const ledger = new Ledger();
        const states = world.witnesses.map((entry) => newWitnessState(world.ledger, entry.id, 0, ledger.S));
        const closed = await closeEpoch(ledger.S, states, 0, undefined);
        const judgeOf = newCloseJudge(ledger.S, closed.ctx, verify);
        const [first, ...rest] = closed.revealed;
        if (first === undefined) {
            throw new Error("no reveal");
        }
        // A relay damages the first witness's inputs (a batch signature changed) and its copy arrives first.
        const damaged = { ...first.inputs, batches: first.inputs.batches.map((item) => ({ ...item, batch: { ...item.batch, sig: { hsig: hex(0) } } })) };
        const broken = { ...first.inputs, reveal: { ...first.inputs.reveal, sig: { hsig: hex(0) } } };
        await noteInputs(judgeOf, first.inputs.batches.length > 0 ? damaged : broken);
        for (const item of rest) {
            if (item.commit.statement.kind === "commit") {
                noteCommit(judgeOf, item.commit.statement);
            }
            await noteInputs(judgeOf, item.inputs);
        }
        // The sound copy, before its commit: the value listing it waits for the commit.
        await noteInputs(judgeOf, first.inputs);
        expect(judgeValue(judgeOf, closed.value)).toBeUndefined();
        expect(missingFor(judgeOf, closed.value)).toEqual([first.reveal.statement.kind === "reveal" ? first.reveal.statement.witness : ""]);
        if (first.commit.statement.kind === "commit") {
            noteCommit(judgeOf, first.commit.statement);
        }
        expect(judgeValue(judgeOf, closed.value)).toBe(true);
    });
});

describe("records' effects at the close", () => {
    it("applies a registration its operator consented to", async () => {
        const ledger = new Ledger();
        const operator = operatorKey("register-operator");
        const verifier = verifierAuthor();
        const registry = new Author("registry.sim");
        const funder = world.owners[1] ?? crypto.keyOf("none");
        // Epoch 0: the operator is attested in `operator`, and the registry is paid enough for its fees.
        await ledger.close([
            attestation(verifier, operator, "operator", hex(21), "high"),
            keyEntry(crypto, funder, { ...recordBase(world.ledger, undefined, FEE), "@type": "MoneyTransfer", recipient: { "@id": registry.account }, amount: amount(10 * FEE) }).proof,
        ]);
        const witnessKey: HsigPublicKey = crypto.keyOf("registry-witness").key;
        const consent = canonicalBytes(operatorConsent(world.ledger, registry.account, witnessKey));
        // Epoch 1: the registry registers its checkpoint key, then offers to witness above it.
        const registered = registry.authorize();
        const register = registry.put(
            (base) => ({
                ...base,
                fee: FEE,
                "@type": "RegisterAction",
                agent: { "@id": accountOfKey(operator) },
                witnessKey,
                actionStatus: "ActiveActionStatus",
                operatorSig: longSig(operator.secret, OPERATOR_DOMAIN, consent),
            }),
            `RegisterAction/${targetRkey(world.ledger)}`,
        );
        const closed = await ledger.close([registered, register]);
        expect(candidateOf(closed.state, registry.account)).toMatchObject({ kind: "candidate", active: true, operator: accountOfKey(operator), key: witnessKey });
    });

    it("counts one ballot per person, whichever of its keys casts it", async () => {
        const ledger = new Ledger();
        const verifier = verifierAuthor();
        const first = crypto.keyOf("voter-first-key");
        const second = crypto.keyOf("voter-new-key");
        const tag = hex(77);
        // Epoch 0: the person is attested with a first key.
        await ledger.close([attestation(verifier, first, "person", tag, "substantial")]);
        // Epoch 1: the person proposes a law.
        const law = keyEntry(crypto, first, {
            ...recordBase(world.ledger, undefined),
            "@type": "Legislation",
            legislationType: "parameters",
            changes: { params: { minBurn: 2 } },
            document: { "@id": niOf(sha256(utf8("law"))) },
        });
        await ledger.close([law.proof]);
        expect(proposalOf(ledger.S, law.id)?.status).toBe("open");
        const ballot = (key: SimKey, previous: string | undefined) =>
            keyEntry(crypto, key, { ...recordBase(world.ledger, previous), "@type": "VoteAction", object: { "@id": niOf(Uint8Array.from(Buffer.from(law.id, "hex"))) }, actionOption: "yes" });
        // Epoch 2: it votes yes, and is attested again with a new key at a higher assurance.
        await ledger.close([ballot(first, law.id).proof, attestation(verifier, second, "person", tag, "high")]);
        expect(proposalOf(ledger.S, law.id)?.yes).toBe(1);
        // Epoch 3: the new key counts now, and votes yes too. Still one person.
        await ledger.close([ballot(second, undefined).proof]);
        expect(proposalOf(ledger.S, law.id)).toMatchObject({ yes: 1, no: 0, abstain: 0 });
    });
});

describe("log authors' checkpoint keys", () => {
    // A copy of a log entry's proof under a checkpoint `key` signed: the same log, tree and entry, another signer.
    const resigned = (proof: EntryProof, key: SimKey): EntryProof =>
        proof.kind === "log" ? { ...proof, log: { ...proof.log, checkpoint: { ...proof.log.checkpoint, sig: crypto.signCheckpoint(key, proof.log.checkpoint.body) } } } : proof;
    // A host that takes every checkpoint as its author's (it follows a stolen identity, say): only the ledger's pin is left.
    const trusting = { verify, checkpoint: (): boolean => true };
    const statesAt = (S: LedgerState, epoch: number): WitnessState[] => world.witnesses.map((entry) => newWitnessState(world.ledger, entry.id, epoch, S));
    const answers = async (states: readonly WitnessState[], proof: EntryProof, hosts: EntryVerifiers = trusting): Promise<string[]> =>
        await Promise.all(
            states.map(async (state) => {
                const judgement = await judge(state, { v: 1, ledger: world.ledger, epoch: state.epoch, entry: proof, chain: [] }, hosts);
                return judgement.ok ? "vote" : judgement.reason;
            }),
        );
    const read = async (S: LedgerState, proof: EntryProof): Promise<ChainEntry> => {
        const entry = await readEntry(proof, world.ledger, S, trusting);
        if (!entry.ok) {
            throw new Error(entry.reason);
        }
        return entry.entry;
    };
    // A vote for an entry at `height`, naming `key` as the one that signed its checkpoint.
    const voteFor = (entry: ChainEntry, epoch: number, height: number, key: HsigPublicKey): Vote => {
        const vote: Vote = { v: 1, kind: "vote", ledger: world.ledger, epoch, account: entry.account, height, entry: entry.id };
        if (entry.record.previous !== undefined) {
            vote.previous = entry.record.previous;
        }
        if (entry.position !== undefined) {
            vote.anchor = { ...entry.position, key: keyDigest(key) };
        }
        return vote;
    };
    // A faulty witness's vote for an entry whatever signed it, naming `key` as the signer, sealed in a batch.
    const faultyVote = async (state: WitnessState, proof: EntryProof, key: HsigPublicKey): Promise<void> => {
        const entry = await read(state.agreed, proof);
        const vote = voteFor(entry, state.epoch, knownHead(state, entry.account).height + 1, key);
        state.open.push(vote);
        state.entries.set(bodyKey(entry.id, vote.anchor), entry.proof);
        await signBatch(state, signerOf(state.self), 64);
    };
    // Whether a witness's reveal would be listed, and why not.
    const listing = async (state: WitnessState): Promise<true | string> => {
        const ctx: CloseContext = { ledger: world.ledger, epoch: state.epoch, epochEnd: T0 + EPOCH_MS * (state.epoch + 1) };
        const { inputs } = draftInputs(state, new Date(ctx.epochEnd).toISOString(), hex(0));
        const weight = witnessSetOf(state.agreed, state.epoch)?.members.find((member) => member.witness === state.self)?.weight ?? 0;
        const verdict = await verifyRevealInputs(state.agreed, ctx, inputs, weight, verify);
        return verdict.ok ? true : verdict.reason;
    };
    // The close of `epoch` from S over reveals built by hand: the first witness's carries `votes`, every one `certified`.
    const handClose = (S: LedgerState, epoch: number, entries: readonly ChainEntry[], votes: readonly Vote[], certified: readonly Vote[] = []) => {
        const ctx: CloseContext = { ledger: world.ledger, epoch, epochEnd: T0 + EPOCH_MS * (epoch + 1) };
        const certificates = certified.map((vote) => ({ vote, voteId: voteId(vote), signers: world.witnesses.map((witness) => witness.id) }));
        const reveals = (witnessSetOf(S, epoch)?.members ?? []).map((member, at): VerifiedReveal => ({
            witness: member.witness,
            weight: member.weight,
            reveal: { v: 1, kind: "reveal", ledger: world.ledger, epoch, witness: member.witness, salt: hex(0), batches: 0, certificates: { count: certificates.length, root: hex(0) }, state: hex(0), evidence: [], at: new Date(ctx.epochEnd).toISOString() },
            digest: hex(at + 1),
            votes: at === 0 ? votes : [],
            certificates,
            entries,
            evidence: [],
            named: new Set(entries.map((entry) => entry.id)),
        }));
        return computeClose(S, ctx, reveals);
    };
    const transferOut = (author: Author, to: string, value: number, rkey: string): EntryProof =>
        author.put((base) => ({ ...base, fee: FEE, "@type": "MoneyTransfer", recipient: { "@id": to }, amount: amount(value) }), `MoneyTransfer/${rkey}`);

    it("refuses a log entry its pinned key did not sign, at every honest witness and at the close", async () => {
        const S = genesisState(world.genesis);
        const verifier = verifierAuthor();
        const forger = crypto.keyOf("forger");
        // A transfer out of the verifier's account, in its log's real shape, under a checkpoint the forger signed.
        const forged = resigned(transferOut(verifier, accountOfKey(forger), 5000, "aaaaaaaaaaaaa"), forger);
        const states = statesAt(S, 0);
        expect(await answers(states, forged)).toEqual(states.map(() => "signature"));
        expect(await answers(states, forged, verifiers)).toEqual(states.map(() => "signature"));
        // One faulty witness votes for it anyway, naming the pinned key, or the forger's: its reveal is not listed.
        const [liar, honest] = states;
        if (liar === undefined || honest === undefined) {
            throw new Error("no witnesses");
        }
        await faultyVote(liar, forged, verifier.log.key.key);
        expect(await listing(liar)).toContain("signed by the checkpoint key each names");
        await faultyVote(honest, forged, forger.key);
        expect(await listing(honest)).toContain("signed by the checkpoint key each names");
        // Nor does the close follow or hold what a vote naming another key than the pin certifies.
        const entry = await read(S, forged);
        const vote = voteFor(entry, 0, 1, forger.key);
        const closed = handClose(S, 0, [entry], [vote], [vote]);
        expect(closed.applied).toEqual([]);
        expect(accountOf(closed.state, verifier.account)).toMatchObject({ height: 0, held: 0, pending: [], blocked: false });
    });

    it("takes a rotation the pinned key signed, and refuses what the old key signs after it", async () => {
        const ledger = new Ledger();
        const verifier = verifierAuthor();
        const old = verifier.log.key;
        const next = verifier.log.nextKey();
        // Epoch 0: the rotation, shown under a checkpoint the pinned key signed. The pin moves at its height.
        await ledger.close([verifier.authorize(next)]);
        expect(checkpointKeyOf(ledger.S, verifier.account)).toEqual({ kind: "checkpoint-key", key: next.key, height: 1 });
        // Epoch 1: a transfer under a checkpoint the old key signed. The host still takes that key (the author had it).
        const stale = resigned(transferOut(verifier, payeeOf(1), 5000, "aaaaaaaaaaaab"), old);
        const states = statesAt(ledger.S, 1);
        expect(await answers(states, stale, verifiers)).toEqual(states.map(() => "signature"));
        const [faulty] = states;
        if (faulty === undefined) {
            throw new Error("no witness");
        }
        await faultyVote(faulty, stale, old.key);
        expect(await listing(faulty)).toContain("signed by the checkpoint key each names");
        const entry = await read(ledger.S, stale);
        const oldVote = voteFor(entry, 1, 2, old.key);
        expect(handClose(ledger.S, 1, [entry], [oldVote], [oldVote]).applied).toEqual([]);
        // The same entry under the new key is certified and applied.
        const closed = await ledger.close([resigned(stale, next)]);
        expect(closed.state.get(leafKeys.account(verifier.account))).toMatchObject({ height: 2, pending: [] });
        expect(accountOf(closed.state, payeeOf(1))?.balance).toBeGreaterThan(0);
    });

    it("rotates in chain order within one epoch", async () => {
        const ledger = new Ledger();
        const verifier = verifierAuthor();
        const old = verifier.log.key;
        const rotation = verifier.authorize(verifier.log.nextKey());
        const above = transferOut(verifier, payeeOf(2), 5000, "aaaaaaaaaaaac");
        // Once the rotation is in a witness's chain, the old key's checkpoint for the entry above it is refused.
        const states = statesAt(ledger.S, 0);
        const certificate = await certify(states, rotation);
        for (const state of states) {
            await lodge(state, [{ certificate, entry: rotation }], verifiers);
        }
        expect(await answers(states, resigned(above, old), verifiers)).toEqual(states.map(() => "signature"));
        // Both, the second under the new key, are applied in one close; the pin is the rotation's.
        const closed = await new Ledger().close([rotation, above]);
        expect(closed.state.get(leafKeys.account(verifier.account))).toMatchObject({ height: 2 });
        expect(checkpointKeyOf(closed.state, verifier.account)?.height).toBe(1);
    });

    it("refuses a rotation the pinned key did not sign", async () => {
        const S = genesisState(world.genesis);
        const verifier = verifierAuthor();
        const next = verifier.log.nextKey();
        // The author signs with the new key before the ledger knows it: the host takes it, the ledger does not.
        verifier.log.use(next.key);
        const early = verifier.authorize(next);
        const states = statesAt(S, 0);
        expect(await answers(states, early, verifiers)).toEqual(states.map(() => "signature"));
        // A forger's rotation to its own key, under its own checkpoint.
        const forger = crypto.keyOf("rotation-forger");
        const forged = resigned(new Author("verifier.sim").authorize(forger), forger);
        expect(await answers(states, forged)).toEqual(states.map(() => "signature"));
        const [faulty] = states;
        if (faulty === undefined) {
            throw new Error("no witness");
        }
        await faultyVote(faulty, forged, verifier.log.key.key);
        expect(await listing(faulty)).toContain("signed by the checkpoint key each names");
        // Even certified, a rotation whose anchor names the key it brings, not the pin, is not applied.
        const entry = await read(S, forged);
        const vote = voteFor(entry, 0, 1, forger.key);
        const closed = handClose(S, 0, [entry], [vote], [vote]);
        expect(closed.applied).toEqual([]);
        expect(checkpointKeyOf(closed.state, verifier.account)?.key).toEqual(checkpointKeyOf(S, verifier.account)?.key);
    });

    it("certifies nothing of an unregistered log account but its registration, and holds nothing for it", async () => {
        const ledger = new Ledger();
        const funder = world.owners[2] ?? crypto.keyOf("none");
        const address = "newcomer.sim";
        // Epoch 0: the account is paid enough for its fees; it has no checkpoint key.
        await ledger.close([keyEntry(crypto, funder, { ...recordBase(world.ledger, undefined, FEE), "@type": "MoneyTransfer", recipient: { "@id": `inp://${address}` }, amount: amount(10 * FEE) }).proof]);
        expect(checkpointKeyOf(ledger.S, `inp://${address}`)).toBeUndefined();
        // Epoch 1: its transfer, signed by the key it will register, is refused as unregistered.
        const early = transferOut(new Author(address), payeeOf(3), 5000, "aaaaaaaaaaaad");
        const states = statesAt(ledger.S, 1);
        expect(await answers(states, early, verifiers)).toEqual(states.map(() => "unregistered"));
        // A single vote, for the transfer or for its registration, holds nothing.
        const newcomer = new Author(address);
        const registration = newcomer.authorize();
        const [transfer, registered] = [await read(ledger.S, early), await read(ledger.S, registration)];
        for (const entry of [transfer, registered]) {
            const vote = voteFor(entry, 1, 1, newcomer.log.key.key);
            expect(accountOf(handClose(ledger.S, 1, [entry], [vote]).state, newcomer.account)).toMatchObject({ height: 0, held: 0, pending: [], blocked: false });
        }
        // Its registration is certified, and the transfer above it with it.
        const closed = await ledger.close([registration, transferOut(newcomer, payeeOf(3), 5000, "aaaaaaaaaaaae")]);
        expect(checkpointKeyOf(closed.state, newcomer.account)).toEqual({ kind: "checkpoint-key", key: newcomer.log.key.key, height: 1 });
        expect(closed.state.get(leafKeys.account(newcomer.account))).toMatchObject({ height: 2 });
    });
});
