import { closeValueId, checkCloseCertificate } from "./close.js";
import type { CloseContext } from "./listing.js";
import { cachingVerifier,OPERATOR_DOMAIN,operatorConsent } from "./signing.js";
import { judgeValue, newCloseJudge, noteCommit, noteInputs, proposeValue, revealAndCommit, type Revealed } from "./closing.js";
import { accountOf, genesisState, type LedgerState, supplyOf, witnessSetOf, candidateOf } from "./ledger.js";
import { castVote, judge, newWitnessState, signBatch, lodge, type WitnessState } from "./witness-node.js";
import { type Certificate, type Vote, type VoteSignature, checkCertificate } from "./witness.js";
import { amount, authorizeRecord, keyEntry, recordBase, SimCrypto, simLedger, SimLog, T0, type SimLedger } from "./simulation/kit.js";
import { personhoodAccountOf } from "./codec.js";
import { logKeyOf } from "./chain.js";
import { canonicalBytes } from "@intentic/network-protocol";
import type { ConsensusRecord } from "./records.js";
import { conservationAlarms } from "./compute.js";
import { leafKeys } from "./state.js";

/* One epoch end to end, with no network between the parties: an owner's entries certified by the genesis witnesses,
   their reveals, the close value they agree, and the state it leaves. */

const crypto = new SimCrypto();
// The owners are no one's (no attestation), so every entry of theirs pays the fee.
const FEE = 100_000;
const world: SimLedger = simLedger(crypto, 7, 3);
const verify = cachingVerifier(crypto.verify);
const verifiers = { verify, checkpoint: crypto.checkpoint };
const accountOfKey = (index: number): string => personhoodAccountOf(world.owners[index]?.key ?? { hsig: "" }) ?? "";

const certify = async (states: readonly WitnessState[], proof: Parameters<typeof judge>[1]["entry"], chain: Parameters<typeof judge>[1]["chain"] = []): Promise<Certificate | undefined> => {
    const parts: { vote: Vote; signature: VoteSignature }[] = [];
    for (const state of states) {
        const judgement = await judge(state, { v: 1, ledger: world.ledger, epoch: state.epoch, entry: proof, chain }, verifiers);
        if (!judgement.ok) {
            continue;
        }
        castVote(state, judgement);
        const witness = world.witnesses.find((entry) => entry.id === state.self);
        const signed = await signBatch(state, crypto.witnessSigner(witness?.key ?? crypto.keyOf("none")), 4096);
        parts.push(...signed);
    }
    const [first] = parts;
    if (first === undefined) {
        return undefined;
    }
    const certificate: Certificate = { vote: first.vote, signatures: parts.map((part) => part.signature).toSorted((a, b) => (a.witness < b.witness ? -1 : 1)) };
    return certificate;
};

const closeEpoch = async (S: LedgerState, states: readonly WitnessState[], epoch: number, previous?: string) => {
    const epochEnd = T0 + 3_600_000 * (epoch + 1);
    const ctx: CloseContext = previous === undefined ? { ledger: world.ledger, epoch, epochEnd } : { ledger: world.ledger, epoch, epochEnd, previous };
    const revealed: Revealed[] = [];
    for (const [at, state] of states.entries()) {
        state.stopped = true;
        const witness = world.witnesses.find((entry) => entry.id === state.self);
        revealed.push(await revealAndCommit(state, ctx, new Date(ctx.epochEnd + at * 1000).toISOString(), "11".repeat(32), crypto.witnessSigner(witness?.key ?? crypto.keyOf("none")), verify));
    }
    const judgeOf = newCloseJudge(S, ctx, verify);
    for (const item of revealed) {
        if (item.commit.statement.kind === "commit") {
            noteCommit(judgeOf, item.commit.statement);
        }
        const verified = await noteInputs(judgeOf, item.inputs);
        expect(verified?.digest).toBe(item.commit.statement.kind === "commit" ? item.commit.statement.digest : "");
    }
    const value = proposeValue(judgeOf);
    if (value === undefined) {
        throw new Error("no value");
    }
    expect(judgeValue(judgeOf, value)).toBe(true);
    const result = judgeOf.values.get(closeValueId(value))?.result;
    expect(result?.alarms).toEqual([]);
    return { value, result, revealed, ctx };
};

describe("one epoch, end to end", () => {
    it("certifies a burn, closes the epoch and applies it, conserving the supply", async () => {
        const S = genesisState(world.genesis);
        const states = world.witnesses.map((entry) => newWitnessState(world.ledger, entry.id, 0, S));
        const owner = world.owners[0];
        if (owner === undefined) {
            throw new Error("no owner");
        }
        const burn = keyEntry(crypto, owner, {
            ...recordBase(world.ledger, undefined, FEE),
            "@type": "BurnAction",
            object: { "@id": `inp://w0.sim/3/${"ab".repeat(32)}` },
            registry: { "@id": "inp://w0.sim" },
            amount: amount(1_000_000),
        });
        const certificate = await certify(states, burn.proof);
        if (certificate === undefined) {
            throw new Error("no certificate");
        }
        const set = witnessSetOf(S, 0);
        expect(set === undefined ? false : (await checkCertificate(certificate, set, verify)).ok).toBe(true);
        for (const state of states) {
            const lodged = await lodge(state, [{ certificate, entry: burn.proof }], verifiers);
            expect(lodged.refused).toEqual([]);
        }
        // A second entry builds on the first through its certificate.
        const transfer = keyEntry(crypto, owner, {
            ...recordBase(world.ledger, burn.id, FEE),
            "@type": "MoneyTransfer",
            recipient: { "@id": accountOfKey(1) },
            amount: amount(2_000_000),
        });
        const second = await certify(states, transfer.proof, [{ certificate, entry: burn.proof }]);
        expect(second?.signatures.length).toBe(7);
        const { value, result } = await closeEpoch(S, states, 0);
        const next = result?.state ?? new Map();
        expect(result?.applied.map((applied) => [applied.entry.id, applied.valid])).toEqual([
            [burn.id, true],
            [transfer.id, true],
        ]);
        expect(accountOf(next, accountOfKey(0))?.head).toBe(transfer.id);
        // 50 FAIRS, less the burn, the transfer and two fees, then a thousandth decayed.
        expect(accountOf(next, accountOfKey(0))?.balance).toBe(Math.floor(((50_000_000 - 3_000_000 - 2 * FEE) * 999) / 1000));
        expect(accountOf(next, accountOfKey(1))?.balance).toBe(Math.floor(((50_000_000 + 2_000_000) * 999) / 1000));
        expect(supplyOf(next).destroyed).toBe(String(1_000_000 + 2 * FEE));
        expect(next.get(leafKeys.registry("inp://w0.sim"))).toMatchObject({ kind: "burn-score", total: "1000000", score: "1000000" });
        expect(conservationAlarms(next)).toEqual([]);
        expect(witnessSetOf(next, 2)?.members.length).toBe(7);
        expect(candidateOf(next, "inp://w0.sim")?.score).toBe(510);
        expect(result?.root).toBe(value.state);
        // Every witness precommits; the close certificate holds under the epoch's set, and not for another value.
        const precommits = [];
        for (const entry of world.witnesses) {
            const statement = { v: 1 as const, kind: "precommit" as const, ledger: world.ledger, epoch: 0, round: 0, witness: entry.id, value: closeValueId(value) };
            precommits.push({ witness: entry.id, sig: await crypto.witnessSigner(entry.key)("ledger.close", statement) });
        }
        const closeCertificate = { value, round: 0, precommits };
        expect(set === undefined ? false : (await checkCloseCertificate(closeCertificate, set, verify)).ok).toBe(true);
        expect(set === undefined ? true : (await checkCloseCertificate({ ...closeCertificate, round: 1 }, set, verify)).ok).toBe(false);
    });

    it("refuses a debit the agreed balance does not cover, and a second entry at a height it voted at", async () => {
        const S = genesisState(world.genesis);
        const state = newWitnessState(world.ledger, "inp://w1.sim", 0, S);
        const owner = world.owners[2];
        if (owner === undefined) {
            throw new Error("no owner");
        }
        const big = keyEntry(crypto, owner, { ...recordBase(world.ledger, undefined, FEE), "@type": "MoneyTransfer", recipient: { "@id": accountOfKey(0) }, amount: amount(60_000_000) });
        const unpaid = keyEntry(crypto, owner, { ...recordBase(world.ledger, undefined), "@type": "MoneyTransfer", recipient: { "@id": accountOfKey(0) }, amount: amount(1) });
        expect(await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: unpaid.proof, chain: [] }, verifiers)).toEqual({ ok: false, reason: "fee" });
        expect(await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: big.proof, chain: [] }, verifiers)).toEqual({ ok: false, reason: "uncovered" });
        const x = keyEntry(crypto, owner, { ...recordBase(world.ledger, undefined, FEE), "@type": "MoneyTransfer", recipient: { "@id": accountOfKey(0) }, amount: amount(1) });
        const y = keyEntry(crypto, owner, { ...recordBase(world.ledger, undefined, FEE), "@type": "MoneyTransfer", recipient: { "@id": accountOfKey(1) }, amount: amount(1) });
        const first = await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: x.proof, chain: [] }, verifiers);
        expect(first.ok).toBe(true);
        if (first.ok) {
            castVote(state, first);
        }
        const again = await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: x.proof, chain: [] }, verifiers);
        expect(again.ok && again.again !== undefined).toBe(true);
        const conflict = await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: y.proof, chain: [] }, verifiers);
        expect(conflict.ok ? "ok" : conflict.reason).toBe("conflict");
        expect(conflict.ok ? undefined : conflict.equivocation?.kind).toBe("owner-equivocation");
        expect(await judge(state, { v: 1, ledger: "ni:///sha-256;AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", epoch: 0, entry: x.proof, chain: [] }, verifiers)).toEqual({ ok: false, reason: "unknown-ledger" });
        expect(await judge(state, { v: 1, ledger: world.ledger, epoch: 1, entry: x.proof, chain: [] }, verifiers)).toEqual({ ok: false, reason: "wrong-epoch" });
        state.stopped = true;
        expect(await judge(state, { v: 1, ledger: world.ledger, epoch: 0, entry: x.proof, chain: [] }, verifiers)).toEqual({ ok: false, reason: "closing" });
    });
    it("applies a registration whose operator signature verifies: the registry becomes a candidate at the close", async () => {
        // Epoch 0: the genesis verifier attests an operator key in `operator`, and an owner funds the registry's fee.
        const S0 = genesisState(world.genesis);
        const states0 = world.witnesses.map((entry) => newWitnessState(world.ledger, entry.id, 0, S0));
        const operator = crypto.keyOf("operator-for-r0");
        const operatorAccount = personhoodAccountOf(operator.key) ?? "";
        const verifierLog = new SimLog(crypto, "verifier.sim");
        const attestation: ConsensusRecord = {
            ...recordBase(world.ledger, undefined),
            "@type": "PersonhoodAttestation",
            era: 0,
            ns: "operator",
            tag: "ab".repeat(32),
            holder: operator.key,
            verifier: { "@id": world.verifier },
            method: "in-person",
            assurance: "high",
            notBefore: 0,
            notAfter: 730,
        };
        const put = verifierLog.put(attestation, logKeyOf(attestation, world.ledger) ?? "", T0);
        const attested = await certify(states0, verifierLog.proof(put.seq, undefined).proof);
        const owner = world.owners[1];
        if (attested === undefined || owner === undefined) {
            throw new Error("no certificate");
        }
        const funding = keyEntry(crypto, owner, { ...recordBase(world.ledger, undefined, FEE), "@type": "MoneyTransfer", recipient: { "@id": "inp://r0.sim" }, amount: amount(1_000_000) });
        const funded = await certify(states0, funding.proof);
        for (const state of states0) {
            await lodge(state, [{ certificate: attested, entry: verifierLog.proof(put.seq, undefined).proof }], verifiers);
            if (funded !== undefined) {
                await lodge(state, [{ certificate: funded, entry: funding.proof }], verifiers);
            }
        }
        const first = await closeEpoch(S0, states0, 0);
        const S1 = first.result?.state ?? new Map();
        expect(first.result?.applied.every((applied) => applied.valid)).toBe(true);
        // Epoch 1: the registry registers its checkpoint key, then offers to witness with the operator's consent above
        // it, paying the fee for each (it is no one's yet).
        const states1 = world.witnesses.map((entry) => newWitnessState(world.ledger, entry.id, 1, S1));
        const registryLog = new SimLog(crypto, "r0.sim");
        const authorize = authorizeRecord(world.ledger, undefined, registryLog.key.key, FEE);
        const authorized = registryLog.put(authorize, logKeyOf(authorize, world.ledger) ?? "", T0);
        const keyShown = registryLog.proof(authorized.seq, undefined);
        const keyCertificate = await certify(states1, keyShown.proof);
        for (const state of states1) {
            if (keyCertificate !== undefined) {
                await lodge(state, [{ certificate: keyCertificate, entry: keyShown.proof }], verifiers);
            }
        }
        const witnessKey = crypto.keyOf("r0-witness").key;
        const register: ConsensusRecord = {
            ...recordBase(world.ledger, keyShown.id, FEE),
            "@type": "RegisterAction",
            agent: { "@id": operatorAccount },
            witnessKey,
            actionStatus: "ActiveActionStatus",
            operatorSig: crypto.signForRecord(operator.secret, OPERATOR_DOMAIN, canonicalBytes(operatorConsent(world.ledger, "inp://r0.sim", witnessKey))),
        };
        const registered = registryLog.put(register, logKeyOf(register, world.ledger) ?? "", T0);
        const shown = registryLog.proof(registered.seq, keyShown.size);
        const certificate = await certify(states1, shown.proof);
        expect(certificate?.signatures.length).toBe(7);
        for (const state of states1) {
            if (certificate !== undefined) {
                await lodge(state, [{ certificate, entry: shown.proof }], verifiers);
            }
        }
        const second = await closeEpoch(S1, states1, 1, closeValueId(first.value));
        expect(second.result?.applied.map((applied) => [applied.entry.record["@type"], applied.valid])).toEqual([
            ["AuthorizeAction", true],
            ["RegisterAction", true],
        ]);
        expect(second.result?.state.get(leafKeys.checkpointKey("inp://r0.sim"))).toEqual({ kind: "checkpoint-key", key: registryLog.key.key, height: 1 });
        expect(candidateOf(second.result?.state ?? new Map(), "inp://r0.sim")).toMatchObject({ key: witnessKey, operator: operatorAccount, active: true });
    });
});
