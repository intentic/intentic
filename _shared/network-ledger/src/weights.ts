import { capWeights, WEIGHT_TOTAL } from "./amounts.js";
import { byText, type Run } from "./close-run.js";
import { burnScoreOf, candidateOf, type LedgerState, type SetLeaf, witnessSetOf } from "./ledger.js";
import type { Params } from "./params.js";
import { leafKeys } from "./state.js";
import type { WitnessSet } from "./witness.js";

/* WHO WITNESSES NEXT (README, Scoring, Accountability and Weights): each member's score after the close, conviction by
   evidence, and the set of epoch e + 2 from what the close of e agreed. */

const jailedAt = (state: LedgerState, witness: string, epoch: number): boolean => {
    const jailedUntil = candidateOf(state, witness)?.jailedUntil;
    return jailedUntil !== undefined && jailedUntil >= epoch;
};

/* The set of e + 1 carried to e + 2, less the witnesses jailed at e + 2, its weight shared again among the rest in
   proportion to their old weights under the operator cap (capWeights, each member's operator from its candidate
   leaf); unchanged if that would leave no one. Evidence keeps a witness out even of a carried set. Sharing in plain
   proportion would let the cap slip: members held at the cap grow past it when the jailed members' weight is shared
   out (nine at 10% and two at 5%, one of those jailed, would leave nine at 10.5%). */
const carried = (state: LedgerState, params: Params, epoch: number, kept: WitnessSet | undefined): SetLeaf | undefined => {
    if (kept === undefined) {
        return undefined;
    }
    const free = kept.members.filter((member) => !jailedAt(state, member.witness, epoch + 2));
    if (free.length === 0) {
        return { kind: "set", members: [...kept.members] };
    }
    const weights = capWeights(
        free.map((member) => ({ witness: member.witness, operator: candidateOf(state, member.witness)?.operator ?? member.witness, raw: BigInt(member.weight) })),
        params.operatorCapBps,
        WEIGHT_TOTAL,
    );
    const keyOf = new Map(free.map((member) => [member.witness, member.key]));
    return { kind: "set", members: weights.map((entry) => ({ witness: entry.witness, weight: entry.weight, key: keyOf.get(entry.witness) ?? { hsig: "" } })) };
};

/* The set of e + 2 from a state after the close of e: active candidates not jailed at e + 2 whose operator counts (in
   `operators`) and whose score and registry burn score are above 0, ranked by burn score × score, the top witnessesMax,
   shared under the operator cap. Too few eligible, or too few keeping a weight, carries `kept` (the set of e + 1). */
export const nextSet = (state: LedgerState, params: Params, epoch: number, operators: ReadonlySet<string>, kept: WitnessSet | undefined): SetLeaf | undefined => {
    const eligible: { witness: string; operator: string; raw: bigint; key: SetLeaf["members"][number]["key"] }[] = [];
    for (const [key, leaf] of state) {
        if (leaf.kind !== "candidate" || !leaf.active || (leaf.jailedUntil !== undefined && leaf.jailedUntil >= epoch + 2)) {
            continue;
        }
        const witness = key.slice("candidate:".length);
        const burns = BigInt(burnScoreOf(state, leafKeys.registry(witness))?.score ?? "0");
        if (leaf.score > 0 && burns > 0n && operators.has(leaf.operator)) {
            eligible.push({ witness, operator: leaf.operator, raw: burns * BigInt(leaf.score), key: leaf.key });
        }
    }
    const keep = carried(state, params, epoch, kept);
    if (eligible.length < params.witnessesMin) {
        return keep;
    }
    const chosen = eligible.toSorted((a, b) => (a.raw === b.raw ? byText(a.witness, b.witness) : a.raw > b.raw ? -1 : 1)).slice(0, params.witnessesMax);
    const weights = capWeights(chosen, params.operatorCapBps, WEIGHT_TOTAL);
    if (weights.length < params.witnessesMin) {
        return keep;
    }
    const keyOf = new Map(chosen.map((candidate) => [candidate.witness, candidate.key]));
    return { kind: "set", members: weights.map((entry) => ({ witness: entry.witness, weight: entry.weight, key: keyOf.get(entry.witness) ?? { hsig: "" } })) };
};

// A member's score change at this close: wrong state, missing data, exact, or absent (README, Scoring).
const scoreDelta = (run: Run, witness: string, singleRoots: ReadonlyMap<string, string> | undefined, appliedIds: readonly string[]): number => {
    const params = run.rules.params;
    const reveal = run.listed.find((listed) => listed.witness === witness);
    if (reveal === undefined) {
        return -params.scoreAbsent;
    }
    const own = singleRoots?.get(witness);
    if (own !== undefined && own !== reveal.reveal.state) {
        return -params.scoreWrong;
    }
    const missing = appliedIds.filter((id) => !reveal.named.has(id)).length;
    return missing > 0 ? -Math.min(missing, params.scoreMissingCap) : params.scoreExact;
};

// Step 8: scores, then conviction (a convicted witness ends the close at score 0, jailed jailEpochs on), then set(e + 2);
// set(e − 1) is no longer kept.
export const reweigh = (run: Run, singleRoots: ReadonlyMap<string, string> | undefined, operators: ReadonlySet<string>): void => {
    const params = run.rules.params;
    const e = run.ctx.epoch;
    const appliedIds = run.applied.map((applied) => applied.entry.id);
    for (const member of run.set.members) {
        const candidate = candidateOf(run.state, member.witness);
        if (candidate !== undefined) {
            const score = Math.min(params.scoreMax, Math.max(0, candidate.score + scoreDelta(run, member.witness, singleRoots, appliedIds)));
            run.state.set(leafKeys.candidate(member.witness), { ...candidate, score });
        }
    }
    for (const reveal of run.listed) {
        for (const item of reveal.evidence) {
            run.convicted.add(item.witness);
        }
    }
    for (const witness of run.convicted) {
        const candidate = candidateOf(run.state, witness);
        if (candidate !== undefined) {
            run.state.set(leafKeys.candidate(witness), { ...candidate, score: 0, jailedUntil: Math.max(candidate.jailedUntil ?? 0, e + params.jailEpochs) });
        }
    }
    const next = nextSet(run.state, params, e, operators, witnessSetOf(run.S, e + 1));
    if (next !== undefined) {
        run.state.set(leafKeys.set(e + 2), next);
    }
    run.state.delete(leafKeys.set(e - 1));
};
