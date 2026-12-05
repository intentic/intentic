import type { Params } from "./params.js";

/* THE INTEGER ARITHMETIC every node must do identically (P2): the quorum, the entry fee, the close's decay and issuance,
   and the apportioning of witness weight under the per-operator cap. Amounts are integer uFAIRS; a product that could
   pass 2^53 is done in BigInt, and every division rounds down unless a line says otherwise. */

// The most an account holds: a credit past it is destroyed (README, Conservation).
export const BALANCE_MAX = Number.MAX_SAFE_INTEGER;
// The weight every witness set shares out.
export const WEIGHT_TOTAL = 10_000;

// More than two thirds of the weight: floor(2W/3) + 1. Two quorums share more than a third.
export const quorumOf = (total: number): number => Math.floor((2 * total) / 3) + 1;
// The most weight that can be faulty while quorums still intersect in an honest witness: W - quorum.
export const faultyMaxOf = (total: number): number => total - quorumOf(total);

// Who may write some entries an epoch without a fee (README, Spam).
export type FeeStanding = "free-eligible" | "fee-only" | "verifier-record";
// The fee the n-th (from 0) entry an account has certified this epoch must carry.
export const requiredFee = (nth: number, standing: FeeStanding, params: Params): number => {
    if (standing === "verifier-record") {
        return 0;
    }
    return standing === "free-eligible" && nth < params.freeEntriesPerEpoch ? 0 : params.entryFee;
};

export interface Decayed {
    readonly balance: number;
    readonly decayed: bigint;
    readonly issued: bigint;
    readonly destroyed: bigint;
}
// One account at a close: keep floor(b * (k - 1) / k), then add the income (a counting person's, else 0). The income is
// issued in full; whatever then stands above BALANCE_MAX is destroyed. Held reserves are not passed here: they do not decay.
export const closeBalance = (balance: number, income: number, params: Params): Decayed => {
    const b = BigInt(balance);
    const k = BigInt(params.equilibriumEpochs);
    const kept = (b * (k - 1n)) / k;
    const raised = kept + BigInt(income);
    const over = raised > BigInt(BALANCE_MAX) ? raised - BigInt(BALANCE_MAX) : 0n;
    return { balance: Number(raised - over), decayed: b - kept, issued: BigInt(income), destroyed: over };
};

// Hamilton's apportionment of `total` among `raws`: floors first, then one more each to the largest remainders, ties to the
// earlier index. Every raw is positive.
export const apportion = (total: bigint, raws: readonly bigint[]): bigint[] => {
    const sum = raws.reduce((acc, raw) => acc + raw, 0n);
    if (sum === 0n) {
        return raws.map(() => 0n);
    }
    const shares = raws.map((raw) => (total * raw) / sum);
    const remainders = raws.map((raw, at) => ({ at, rest: total * raw - (shares[at] ?? 0n) * sum }));
    let left = total - shares.reduce((acc, share) => acc + share, 0n);
    for (const { at } of remainders.toSorted((a, b) => (a.rest === b.rest ? a.at - b.at : a.rest > b.rest ? -1 : 1))) {
        if (left === 0n) {
            break;
        }
        shares[at] = (shares[at] ?? 0n) + 1n;
        left -= 1n;
    }
    return shares;
};

export interface Candidate {
    readonly witness: string;
    readonly operator: string;
    readonly raw: bigint;
}
export interface Weighted {
    readonly witness: string;
    readonly weight: number;
}

/* A set's weights from its chosen candidates (already the top witnessesMax by raw, README Weights): WEIGHT_TOTAL shared
   by raw, no operator above the cap. The cap is operatorCapBps of the total, raised to ceil(total / operators) when there
   are too few operators to fit under it. Operators over the cap are fixed at it and the rest re-shared among the others
   until none is over (it ends: the others can always take what is left). An operator's weight is then shared among its
   witnesses by raw. A witness whose share rounds to 0 is left out. Sorted by witness. */
export const capWeights = (candidates: readonly Candidate[], capBps: number, total = WEIGHT_TOTAL): Weighted[] => {
    const operators = [...new Set(candidates.map((candidate) => candidate.operator))].toSorted();
    const rawOf = (operator: string): bigint => candidates.filter((candidate) => candidate.operator === operator).reduce((acc, candidate) => acc + candidate.raw, 0n);
    const cap = BigInt(Math.max(Math.floor((capBps * total) / 10_000), Math.ceil(total / Math.max(operators.length, 1))));
    const fixed = new Map<string, bigint>();
    for (;;) {
        const free = operators.filter((operator) => !fixed.has(operator));
        const left = BigInt(total) - [...fixed.values()].reduce((acc, weight) => acc + weight, 0n);
        const shares = apportion(left, free.map((operator) => rawOf(operator)));
        const over = free.filter((_, at) => (shares[at] ?? 0n) > cap);
        if (over.length === 0) {
            free.forEach((operator, at) => fixed.set(operator, shares[at] ?? 0n));
            break;
        }
        for (const operator of over) {
            fixed.set(operator, cap);
        }
    }
    const out: Weighted[] = [];
    for (const operator of operators) {
        const mine = candidates.filter((candidate) => candidate.operator === operator).toSorted((a, b) => (a.witness < b.witness ? -1 : 1));
        const shares = apportion(fixed.get(operator) ?? 0n, mine.map((candidate) => candidate.raw));
        mine.forEach((candidate, at) => {
            const weight = Number(shares[at] ?? 0n);
            if (weight > 0) {
                out.push({ witness: candidate.witness, weight });
            }
        });
    }
    return out.toSorted((a, b) => (a.witness < b.witness ? -1 : 1));
};
