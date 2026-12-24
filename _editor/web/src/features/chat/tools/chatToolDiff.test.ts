import { allDiffRows, diffRows, diffStat } from "./chatToolDiff";

const lines = (count: number, tag = `line`): string[] => Array.from({ length: count }, (_, index) => `${tag} ${index}`);
const drawn = (before: string | undefined, after: string): string[] =>
    diffRows(before, after).map((row) => `${{ add: `+`, del: `-`, context: ` `, skip: `~` }[row.type]}${row.text}`);

it.each([
    [`a whole-file write`, undefined, `a\nb`, [`+a`, `+b`]],
    [`a replaced line`, `keep\nold\ntail`, `keep\nnew\ntail`, [` keep`, `-old`, `+new`, ` tail`]],
    [`an insertion`, `a\nc`, `a\nb\nc`, [` a`, `+b`, ` c`]],
    [`a file emptied`, `a`, ``, [`-a`]],
])(`draws %s`, (_what, before, after, rows) => {
    expect(drawn(before, after)).toEqual(rows);
});

it(`folds a long unchanged run to the lines beside the change, and caps the rows but never the count`, () => {
    const shared = lines(20).join(`\n`);
    expect(drawn(`start\n${shared}`, `changed\n${shared}`)).toEqual([`-start`, `+changed`, ` line 0`, ` line 1`, ` line 2`, expect.stringMatching(/^~.*17/)]);

    const whole = lines(500).join(`\n`);
    expect(diffRows(undefined, whole)).toHaveLength(161);
    expect(allDiffRows(undefined, whole)).toHaveLength(500);
    expect(diffStat(undefined, whole)).toEqual({ additions: 500, deletions: 0 });
});

// The card's own 250,000-cell budget: the sides differ at both ends, so trimming what they share there cannot shrink them.
it(`still finds the lines two long sides share, and replaces the whole where they share none rather than searching on`, () => {
    const sides = (end: string): string => [`${end} head`, ...lines(499, `shared`), `${end} tail`].join(`\n`);
    expect(diffStat(sides(`old`), sides(`new`))).toEqual({ additions: 2, deletions: 2 });
    expect(diffStat(lines(501, `old`).join(`\n`), lines(501, `new`).join(`\n`))).toEqual({ additions: 501, deletions: 501 });
});
