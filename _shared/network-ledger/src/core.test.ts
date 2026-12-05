import { inclusionProof, leafHash, utf8 } from "@intentic/network-protocol";
import { newAgreement, receive, startAgreement, timeout, type AgreementOutput, type AgreementState, type Oracle } from "./agreement.js";
import { type CloseStatement, type CloseValue, closeValueId, type SignedClose } from "./close.js";
import { checkEvidence } from "./evidence.js";
import { accountOf, genesisState, rulesOf, witnessSetOf } from "./ledger.js";
import { balanceIn, burnTotalIn, followClose, lightClientOf, verifyLightProof, weightIn } from "./light.js";
import { leafKeys, proveState } from "./state.js";
import { nextSet } from "./weights.js";
import { type BatchHeader, inclusionProofs } from "./witness.js";
import { SimCrypto, simLedger } from "./simulation/kit.js";
import { runScenario } from "./simulation/scenario.js";

/* THE PIECES ON THEIR OWN: batch proofs, the light client, evidence, the agreement, and the set carried past a jailed
   witness. */

const crypto = new SimCrypto();
const world = simLedger(crypto, 7, 2);
const hex = (n: number): string => n.toString(16).padStart(64, "0");

describe("batch proofs", () => {
    it("are RFC 6962's audit paths, for every leaf of trees of 1 to 40 leaves", () => {
        for (let size = 1; size <= 40; size++) {
            const leaves = Array.from({ length: size }, (_, at) => leafHash(utf8(String(at))));
            const { proofs } = inclusionProofs(leaves);
            expect(proofs).toEqual(leaves.map((_, index) => inclusionProof(index, leaves)));
        }
    });
});

describe("a light client", () => {
    it("follows close certificates from genesis and proves a balance, a burn score and a weight against the last", async () => {
        const report = await runScenario(11, { calm: true, byzantine: 0, witnesses: 7 });
        expect(report.violations).toEqual([]);
        let client = lightClientOf(report.genesis);
        for (let epoch = 0; epoch <= report.lastClosed; epoch++) {
            const close = report.observer.closeOf(epoch);
            if (close === undefined) {
                throw new Error(`no close ${String(epoch)}`);
            }
            const next = await followClose(client, close.certificate, proveState(close.state, leafKeys.set(epoch + 2)), report.verify);
            expect(next.ok ? "" : next.reason).toBe("");
            client = next.ok ? next.value : client;
        }
        const last = report.observer.closeOf(report.lastClosed);
        const set = client.sets.get(report.lastClosed);
        if (last === undefined || set === undefined) {
            throw new Error("no last close");
        }
        const funded = [...last.state.entries()].find(([key, leaf]) => key.startsWith("account:") && leaf.kind === "account" && leaf.balance > 0);
        const account = funded?.[0].slice("account:".length) ?? "";
        const witness = "inp://w0.sim";
        const nobody = `ph:${"0".repeat(64)}`;
        const keys = [leafKeys.account(account), leafKeys.registry(witness), leafKeys.set(report.lastClosed + 1), leafKeys.account(nobody)];
        const proven = await verifyLightProof({ close: last.certificate, proofs: keys.map((key) => proveState(last.state, key)) }, client.ledger, set, report.verify);
        if (!proven.ok) {
            throw new Error(proven.reason);
        }
        expect(balanceIn(proven.value, account)?.balance).toBe(accountOf(last.state, account)?.balance);
        const burned = last.state.get(leafKeys.registry(witness));
        expect(burnTotalIn(proven.value, leafKeys.registry(witness))?.total).toBe(burned?.kind === "burn-score" ? BigInt(burned.total) : undefined);
        const weight = witnessSetOf(last.state, report.lastClosed + 1)?.members.find((member) => member.witness === witness)?.weight;
        expect(weightIn(proven.value, report.lastClosed + 1, witness)).toBe(weight);
        expect(proven.value.get(leafKeys.account(nobody))).toBeNull();
        // A leaf changed under the proof, a close skipped and a certificate checked against the wrong set all fail.
        const honest = proveState(last.state, leafKeys.account(account));
        const forged = honest.value?.kind === "account" ? { ...honest, value: { ...honest.value, balance: honest.value.balance + 1 } } : honest;
        expect((await verifyLightProof({ close: last.certificate, proofs: [forged] }, client.ledger, set, report.verify)).ok).toBe(false);
        const previous = report.observer.closeOf(report.lastClosed - 1);
        expect(previous === undefined ? false : (await followClose(client, previous.certificate, proveState(previous.state, leafKeys.set(report.lastClosed + 1)), report.verify)).ok).toBe(false);
        const stranger = { ...set, members: set.members.map((member, at) => ({ ...member, key: set.members[(at + 1) % set.members.length]?.key ?? member.key })) };
        expect((await verifyLightProof({ close: last.certificate, proofs: [honest] }, client.ledger, stranger, report.verify)).ok).toBe(false);
    });
});

describe("evidence", () => {
    const S = genesisState(world.genesis);
    const setOf = (epoch: number) => witnessSetOf(S, epoch);
    const witness = world.witnesses[0];
    if (witness === undefined) {
        throw new Error("no witness");
    }
    const signer = crypto.witnessSigner(witness.key);
    const header = (number: number, root: string): BatchHeader => ({ v: 1, kind: "batch", ledger: world.ledger, epoch: 0, witness: witness.id, number, count: 1, root });

    it("convicts two batches with one number, and a batch a reveal left out, and nothing forged", async () => {
        const first = { header: header(0, hex(1)), sig: await signer("ledger.batch", header(0, hex(1))) };
        const second = { header: header(0, hex(2)), sig: await signer("ledger.batch", header(0, hex(2))) };
        expect(await checkEvidence({ kind: "double-batch", ledger: world.ledger, witness: witness.id, first, second }, world.ledger, setOf, crypto.verify)).toMatchObject({ ok: true, witness: witness.id });
        const reveal = { v: 1 as const, kind: "reveal" as const, ledger: world.ledger, epoch: 0, witness: witness.id, salt: hex(0), batches: 0, certificates: { count: 0, root: hex(0) }, state: hex(0), evidence: [], at: "2027-01-01T01:00:00.000Z" };
        const signedReveal = { statement: reveal, sig: await signer("ledger.close", reveal) };
        expect((await checkEvidence({ kind: "hidden-batch", ledger: world.ledger, witness: witness.id, reveal: signedReveal, batch: first }, world.ledger, setOf, crypto.verify)).ok).toBe(true);
        const other = world.witnesses[1]?.id ?? "";
        expect((await checkEvidence({ kind: "double-batch", ledger: world.ledger, witness: other, first, second }, world.ledger, setOf, crypto.verify)).ok).toBe(false);
        expect((await checkEvidence({ kind: "double-batch", ledger: world.ledger, witness: witness.id, first, second }, world.ledger, () => undefined, crypto.verify)).ok).toBe(false);
    });
});

describe("the agreement", () => {
    const S = genesisState(world.genesis);
    const set = witnessSetOf(S, 0);
    if (set === undefined) {
        throw new Error("no set");
    }
    const value: CloseValue = { v: 1, kind: "close", ledger: world.ledger, epoch: 0, reveals: set.members.map((member) => ({ witness: member.witness, digest: hex(5) })), state: hex(6), closedAt: "2027-01-01T01:00:01.000Z" };
    const oracle: Oracle = { valid: (candidate) => closeValueId(candidate) === closeValueId(value), propose: () => value };

    // Runs every witness in `up` to quiescence, delivering every statement to all of them; returns the decisions.
    const run = async (up: readonly string[], firstRoundSilent: boolean): Promise<Map<string, string>> => {
        const states = new Map<string, AgreementState>(up.map((witness) => [witness, newAgreement(world.ledger, 0, witness, set, rulesOf(S).params)]));
        const queue: SignedClose[] = [];
        const timers: { witness: string; kind: "propose" | "prevote" | "precommit"; round: number }[] = [];
        const decided = new Map<string, string>();
        const take = async (witness: string, out: AgreementOutput): Promise<void> => {
            const key = world.witnesses.find((candidate) => candidate.id === witness)?.key;
            for (const said of out.send) {
                const silent = firstRoundSilent && said.kind === "proposal" && said.round === 0;
                if (key !== undefined && !silent) {
                    queue.push({ statement: said satisfies CloseStatement, sig: await crypto.witnessSigner(key)("ledger.close", said) });
                }
            }
            timers.push(...out.timers.map((timer) => ({ witness, kind: timer.kind, round: timer.round })));
            if (out.decided !== undefined) {
                decided.set(witness, closeValueId(out.decided.value));
            }
        };
        for (const [witness, state] of states) {
            await take(witness, startAgreement(state, oracle));
        }
        for (let steps = 0; steps < 10_000 && decided.size < up.length; steps++) {
            const signed = queue.shift();
            if (signed !== undefined) {
                for (const [witness, state] of states) {
                    await take(witness, receive(state, signed, oracle));
                }
                continue;
            }
            const timer = timers.shift();
            const state = timer === undefined ? undefined : states.get(timer.witness);
            if (timer === undefined || state === undefined) {
                break;
            }
            await take(timer.witness, timeout(state, timer.kind, timer.round, oracle));
        }
        return decided;
    };

    it("decides one value with every witness up, and with a silent first proposer and two witnesses down", async () => {
        const all = set.members.map((member) => member.witness);
        const decided = await run(all, false);
        expect([...new Set(decided.values())]).toEqual([closeValueId(value)]);
        expect(decided.size).toBe(7);
        const five = await run(all.slice(0, 5), true);
        expect([...new Set(five.values())]).toEqual([closeValueId(value)]);
        expect(five.size).toBe(5);
    });

    it("names a witness that signs two prevotes in one round", async () => {
        const state = newAgreement(world.ledger, 0, set.members[0]?.witness ?? "", set, rulesOf(S).params);
        const key = world.witnesses[1]?.key;
        if (key === undefined) {
            throw new Error("no key");
        }
        const prevote = (target: string | null): CloseStatement => ({ v: 1, kind: "prevote", ledger: world.ledger, epoch: 0, round: 0, witness: world.witnesses[1]?.id ?? "", value: target });
        const sign = async (said: CloseStatement): Promise<SignedClose> => ({ statement: said, sig: await crypto.witnessSigner(key)("ledger.close", said) });
        receive(state, await sign(prevote(null)), oracle);
        const out = receive(state, await sign(prevote(hex(9))), oracle);
        expect(out.evidence.map((item) => [item.kind, item.witness])).toEqual([["double-close", world.witnesses[1]?.id ?? ""]]);
    });
});

describe("the set carried to e + 2", () => {
    it("leaves a jailed witness out and shares its weight among the rest", () => {
        const S = genesisState(world.genesis);
        const jailed = world.witnesses[3]?.id ?? "";
        const candidate = S.get(leafKeys.candidate(jailed));
        if (candidate?.kind !== "candidate") {
            throw new Error("no candidate");
        }
        S.set(leafKeys.candidate(jailed), { ...candidate, jailedUntil: 9 });
        const next = nextSet(S, rulesOf(S).params, 0, new Set(), witnessSetOf(S, 1));
        expect(next?.members.map((member) => member.witness)).toEqual(world.witnesses.map((witness) => witness.id).filter((id) => id !== jailed));
        expect(next?.members.reduce((sum, member) => sum + member.weight, 0)).toBe(10_000);
        expect(new Set(next?.members.map((member) => member.weight))).toEqual(new Set([1666, 1667]));
    });
});
