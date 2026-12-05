import { fail, pass, type Verdict } from "@intentic/network-protocol";
import type { z } from "zod";
import { checkCloseCertificate, type CloseCertificate, closeValueId } from "./close.js";
import { ledgerIdOf } from "./codec.js";
import { genesisSet } from "./ledger.js";
import type { Genesis } from "./params.js";
import type { HsigVerifier } from "./signing.js";
import { type Leaf, leafKeys, type LightProofSchema, type StateProof, verifyState } from "./state.js";
import type { WitnessSet } from "./witness.js";

/* WHAT A LIGHT CLIENT TRUSTS (README, The state; P5). It pins the ledger id, computes the sets of epochs 0 and 1 from
   the genesis document, then walks one close certificate per epoch: each checked against its epoch's set, chained to the
   value before by `previous`, and carrying the proof of the set two epochs on. Any leaf (a balance, a tally, a burn
   score, a witness's weight) is then proven against the latest root. */

export type LightProof = z.infer<typeof LightProofSchema>;

export interface LightClient {
    readonly ledger: string;
    // The sets the client knows, by epoch.
    readonly sets: Map<number, WitnessSet>;
    // The last close it followed: its epoch, value id and state root.
    readonly last?: { readonly epoch: number; readonly id: string; readonly root: string };
}

export const lightClientOf = (genesis: Genesis): LightClient => ({
    ledger: ledgerIdOf(genesis),
    sets: new Map([
        [0, { epoch: 0, members: genesisSet(genesis, 0).members }],
        [1, { epoch: 1, members: genesisSet(genesis, 1).members }],
    ]),
});

// Follows the close certificate of the next epoch, with the proof of `set:<e + 2>` under it.
export const followClose = async (client: LightClient, close: CloseCertificate, nextSet: StateProof, verify: HsigVerifier): Promise<Verdict<LightClient>> => {
    const { value } = close;
    const expected = client.last === undefined ? 0 : client.last.epoch + 1;
    const set = client.sets.get(value.epoch);
    if (value.ledger !== client.ledger || value.epoch !== expected || set === undefined) {
        return fail(`the close is not epoch ${String(expected)} of this ledger`);
    }
    if (value.previous !== client.last?.id) {
        return fail("the close does not follow the last one");
    }
    const check = await checkCloseCertificate(close, set, verify);
    if (!check.ok) {
        return fail(check.reason);
    }
    if (nextSet.key !== leafKeys.set(value.epoch + 2) || nextSet.value?.kind !== "set" || !verifyState(nextSet, value.state)) {
        return fail(`the proof of set ${String(value.epoch + 2)} does not hold under the close`);
    }
    const sets = new Map(client.sets);
    sets.set(value.epoch + 2, { epoch: value.epoch + 2, members: nextSet.value.members });
    sets.delete(value.epoch - 1);
    return pass({ ledger: client.ledger, sets, last: { epoch: value.epoch, id: closeValueId(value), root: value.state } });
};

/* The leaves a light proof shows, by key (null for one proven absent), once its close certificate is of `ledger` and
   holds under `set`. The ledger is checked here because a precommit names it but a set does not: witnesses that sign
   for two ledgers (a test ledger beside the real one, a fork) under the same keys would otherwise prove one ledger's
   balances as the other's. */
export const verifyLightProof = async (proof: LightProof, ledger: string, set: WitnessSet, verify: HsigVerifier): Promise<Verdict<Map<string, Leaf | null>>> => {
    if (proof.close.value.ledger !== ledger) {
        return fail("the close is another ledger's");
    }
    const check = await checkCloseCertificate(proof.close, set, verify);
    if (!check.ok) {
        return fail(check.reason);
    }
    const leaves = new Map<string, Leaf | null>();
    for (const item of proof.proofs) {
        if (!verifyState(item, proof.close.value.state)) {
            return fail(`the proof of ${item.key} does not hold under the close`);
        }
        leaves.set(item.key, item.value);
    }
    return pass(leaves);
};

// The readings a light client wants, from proven leaves.
export const balanceIn = (leaves: ReadonlyMap<string, Leaf | null>, account: string): { readonly balance: number; readonly held: number } | undefined => {
    const leaf = leaves.get(leafKeys.account(account));
    return leaf?.kind === "account" ? { balance: leaf.balance, held: leaf.held } : undefined;
};
export const tallyIn = (leaves: ReadonlyMap<string, Leaf | null>, law: string): { readonly yes: number; readonly no: number; readonly abstain: number; readonly status: string } | undefined => {
    const leaf = leaves.get(leafKeys.proposal(law));
    return leaf?.kind === "proposal" ? { yes: leaf.yes, no: leaf.no, abstain: leaf.abstain, status: leaf.status } : undefined;
};
export const burnTotalIn = (leaves: ReadonlyMap<string, Leaf | null>, key: string): { readonly total: bigint; readonly score: bigint } | undefined => {
    const leaf = leaves.get(key);
    return leaf?.kind === "burn-score" ? { total: BigInt(leaf.total), score: BigInt(leaf.score) } : undefined;
};
export const weightIn = (leaves: ReadonlyMap<string, Leaf | null>, epoch: number, witness: string): number | undefined => {
    const leaf = leaves.get(leafKeys.set(epoch));
    return leaf?.kind === "set" ? (leaf.members.find((member) => member.witness === witness)?.weight ?? 0) : undefined;
};
