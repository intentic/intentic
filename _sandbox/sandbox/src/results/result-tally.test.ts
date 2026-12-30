import { TRIAL_SIDE, type ConversationResult } from "@intentic/sandbox-contract/schemas/results";
import type { ResultLedger } from "./result-ledger.js";
import { differenceOf, resultsBeside, trialReading } from "./result-tally.js";

const TRIAL = { skill: "house-ui", since: "2026-12-30T00:00:00.000Z" };
const KEY = "house-ui@2026-12-30T00:00:00.000Z";
const judged = (result: ConversationResult) => ({ at: 9, result, corrections: 0, why: "" });

// `right` of `of` conversations on one side, the wrong ones first, reaching for the skill one after another.
const side = (held: boolean, right: number, of: number, from = 0): ResultLedger["conversations"] =>
    Object.fromEntries(
        Array.from({ length: of }, (_, n) => [
            `${held ? "held" : "had"}-${from + n}`,
            { at: 1, skills: held ? [] : ["house-ui"], trials: { [KEY]: { at: from + n, held } }, judged: judged(n < of - right ? "corrected" : "right") },
        ]),
    );
const ledger = (conversations: ResultLedger["conversations"], ended: ResultLedger["ended"] = {}): ResultLedger => ({ conversations, ended });

test("a skill's conversations are counted beside everybody's, without the ones nobody could tell of", () => {
    const rows: ResultLedger["conversations"] = {
        a: { at: 1, skills: ["house-ui"], judged: judged("right") },
        b: { at: 1, skills: ["house-ui"], judged: judged("failed") },
        c: { at: 1, skills: ["house-ui"], judged: judged("unclear") },
        d: { at: 1, skills: ["house-ui"] },
        e: { at: 1, skills: [], judged: judged("corrected") },
    };
    expect(resultsBeside(ledger(rows), (_id, { skills }) => skills.includes("house-ui"))).toEqual({
        own: { judged: 2, right: 1, failed: 1 },
        all: { judged: 3, right: 1, failed: 1 },
    });
    expect(resultsBeside(ledger(rows), (_id, { skills }) => skills.includes("motion"))).toBeUndefined();
});

// The published worked example of the method (Newcombe 1998, method 10): 56 of 70 against 48 of 80.
test("the interval around a difference is Newcombe's", () => {
    expect(differenceOf({ judged: 70, right: 56, failed: 0 }, { judged: 80, right: 48, failed: 0 })).toEqual({ points: 20, low: 5, high: 33 });
});

test("a test says nothing until both sides are full, however far apart they already are", () => {
    const early = trialReading(ledger({ ...side(false, 140, 150), ...side(true, 20, 149) }), TRIAL);
    expect(early).toMatchObject({ outcome: "running", side: TRIAL_SIDE, with: { judged: 150 }, without: { judged: 149 } });
    expect(early.difference).toBeUndefined();
});

test.each([
    [132, 105, "helps"],
    [105, 132, "hurts"],
    [124, 120, "same"],
] as const)("%i right with it and %i without says %s", (had, held, outcome) => {
    expect(trialReading(ledger({ ...side(false, had, 150), ...side(true, held, 150) }), TRIAL).outcome).toBe(outcome);
});

test("a side that filled sooner counts no more than its share, and another test's conversations not at all", () => {
    const rows = { ...side(false, 150, 150), ...side(false, 0, 80, 200), ...side(true, 150, 150) };
    expect(trialReading(ledger(rows), TRIAL)).toMatchObject({ outcome: "same", with: { judged: 150, right: 150 } });
    expect(trialReading(ledger(rows), { ...TRIAL, since: "2027-02-01T00:00:00.000Z" })).toMatchObject({ outcome: "running", with: { judged: 0 } });
});

test("a test that ended keeps the answer it gave", () => {
    const ended = trialReading(ledger({ ...side(false, 132, 150), ...side(true, 105, 150) }), TRIAL);
    expect(trialReading(ledger({}, { [KEY]: ended }), TRIAL)).toEqual(ended);
});
