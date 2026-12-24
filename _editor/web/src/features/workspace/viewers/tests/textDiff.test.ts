import { diffSequence, pairEdits, similarity, wordDiff } from "@intentic/ui/diff";

// The kit's diff machinery, tested here beside the readings built on it: the kit has no runner of its own.

it.each([
    [`the words that moved`, `We open at nine every day.`, `We open at eight every weekday.`, [`nine`, `day`], [`eight`, `weekday`]],
    [`a comma as the comma, not the word beside it`, `Bread, cakes and pies`, `Bread, cakes, and pies`, [], [`,`]],
    [`a phrase as one mark rather than word by word`, `Hello`, `Hello, and welcome`, [], [`, and welcome`]],
])(`marks %s`, (_, before, after, removed, added) => {
    const of = (kind: string): string[] => wordDiff(before, after).flatMap((segment) => (segment.kind === kind ? [segment.text] : []));
    expect([of(`removed`), of(`added`)]).toEqual([removed, added]);
});

const paired = (before: string[], after: string[], mayPair?: (before: string, after: string) => boolean): string[] =>
    pairEdits(diffSequence(before, after, (left, right) => left === right)!, mayPair).map((op) =>
        op.kind === `same` || op.kind === `pair` ? `${op.kind} ${op.before}>${op.after}` : `${op.kind} ${op.item}`,
    );

it(`pairs a removal with the addition after it, never across a kept item, and leaves the surplus or a vetoed pair whole`, () => {
    expect(paired([`a`, `b`, `c`, `d`], [`a`, `B`, `C`, `E`, `d`])).toEqual([`same a>a`, `pair b>B`, `pair c>C`, `added E`, `same d>d`]);
    expect(paired([`x`, `k`], [`k`, `y`])).toEqual([`removed x`, `same k>k`, `added y`]);
    expect(paired([`k`, `old`], [`k`, `new`], () => false)).toEqual([`same k>k`, `removed old`, `added new`]);
});

it(`measures how much of two texts is the same text`, () => {
    expect([similarity(`We open at nine.`, `We open at nine.`), similarity(``, ``), similarity(`Some`, ``)]).toEqual([1, 1, 0]);
    expect(similarity(`We open at nine.`, `We open at eight.`)).toBeGreaterThan(0.7);
    expect(similarity(`Refunds are manual.`, `The signup spec covers the happy path.`)).toBeLessThan(0.2);
});
