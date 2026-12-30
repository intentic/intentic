import { type ResultsBeside, type ResultTally, type SkillTrial, type SkillTrialReading, TRIAL_SIDE } from "@intentic/sandbox-contract/schemas/results";
import { type ResultLedger, type ResultRow, trialKey, type TrialReach } from "./result-ledger.js";

// The arithmetic over judged conversations: how a skill's or a note's turned out beside everybody's, and what a test's two
// halves say of each other. Pure over the ledger.

type JudgedRow = ResultRow & { readonly judged: NonNullable<ResultRow["judged"]> };

// One whose result could be told. One that could not is no sample of either half: it says nothing for or against.
const told = (row: ResultRow): row is JudgedRow => row.judged !== undefined && row.judged.result !== "unclear";

const tallyOf = (rows: readonly ResultRow[]): ResultTally => {
    const judged = rows.filter(told);
    return {
        judged: judged.length,
        right: judged.filter((row) => row.judged.result === "right").length,
        failed: judged.filter((row) => row.judged.result === "failed").length,
    };
};

/** How the conversations `used` names turned out, beside all of them; undefined until one of them has been judged. */
export const resultsBeside = (ledger: ResultLedger, used: (id: string, row: ResultRow) => boolean): ResultsBeside | undefined => {
    const rows = Object.entries(ledger.conversations);
    const own = tallyOf(rows.filter(([id, row]) => used(id, row)).map(([, row]) => row));
    return own.judged === 0 ? undefined : { own, all: tallyOf(rows.map(([, row]) => row)) };
};

// 95% two-sided normal quantile.
const Z = 1.96;

// Wilson's interval for a share, which holds at the shares near one these are, where the plain one runs past 100%.
const wilson = ({ right, judged }: ResultTally): { readonly share: number; readonly low: number; readonly high: number } => {
    const share = right / judged;
    const spread = Z * Math.sqrt((share * (1 - share)) / judged + Z ** 2 / (4 * judged ** 2));
    const middle = share + Z ** 2 / (2 * judged);
    const scale = 1 + Z ** 2 / judged;
    return { share, low: (middle - spread) / scale, high: (middle + spread) / scale };
};

/** How much more often `a` was right than `b`, in points, with Newcombe's interval, which is built from Wilson's two. */
export const differenceOf = (a: ResultTally, b: ResultTally): { readonly points: number; readonly low: number; readonly high: number } => {
    const [left, right] = [wilson(a), wilson(b)];
    const difference = left.share - right.share;
    const points = (share: number): number => Math.round(share * 100);
    return {
        points: points(difference),
        low: points(difference - Math.hypot(left.share - left.low, right.high - right.share)),
        high: points(difference + Math.hypot(left.high - left.share, right.share - right.low)),
    };
};

const outcomeOf = ({ low, high }: { readonly low: number; readonly high: number }): SkillTrialReading["outcome"] => (low > 0 ? "helps" : high < 0 ? "hurts" : "same");

/** What a test says: what it said as it ended, else how far each half is, and an answer the moment both are full. */
export const trialReading = (ledger: ResultLedger, trial: SkillTrial, side: number = TRIAL_SIDE): SkillTrialReading => {
    const key = trialKey(trial);
    const ended = ledger.ended[key];
    if (ended !== undefined) {
        return ended;
    }
    const half = (held: boolean): ResultTally => {
        const reached = Object.values(ledger.conversations)
            .flatMap((row) => {
                const reach: TrialReach | undefined = row.trials?.[key];
                return told(row) && reach !== undefined && reach.held === held ? [{ row, at: reach.at }] : [];
            })
            .toSorted((a, b) => a.at - b.at);
        // The first ones to reach for it and no more, so a half that filled sooner weighs no more than the other.
        return tallyOf(reached.slice(0, side).map(({ row }) => row));
    };
    const [given, without] = [half(false), half(true)];
    const reading = { since: trial.since, with: given, without, side };
    if (given.judged < side || without.judged < side) {
        return { ...reading, outcome: "running" };
    }
    const difference = differenceOf(given, without);
    return { ...reading, outcome: outcomeOf(difference), difference };
};
