// Needs jsdom: the module reads a stored preference and calls useLayout at import.
import "@intentic/testing/dom";
import { bigger, shownStat, sumCode, weightFill } from "./changeWeight";

it(`reads code-only counts while comments are hidden, and git's own for a file with no code reading`, () => {
    const code = { additions: 4, deletions: 1 };
    expect(shownStat(true, code, 26, 9)).toEqual(code);
    expect(shownStat(false, code, 26, 9)).toEqual({ additions: 26, deletions: 9 });
    expect(shownStat(true, undefined, 26, 9)).toEqual({ additions: 26, deletions: 9 });
    expect(sumCode([{ code, additions: 26, deletions: 9 }, { additions: 40, deletions: 2 }])).toEqual({ additions: 44, deletions: 3 });
});

it(`ranks by lines added, then deleted, and leaves equals in path order`, () => {
    expect(bigger({ additions: 131, deletions: 0 }, { additions: 12, deletions: 900 })).toBeLessThan(0);
    expect(bigger({ additions: 0, deletions: 900 }, { additions: 0, deletions: 12 })).toBeLessThan(0);
    expect(bigger({ additions: 4, deletions: 1 }, { additions: 4, deletions: 1 })).toBe(0);
});

it(`fills the rail between a visible stub and its track, and nothing for no additions`, () => {
    expect(weightFill(1, 5000)).toBeGreaterThanOrEqual(0.14);
    expect(weightFill(200, 2000)).toBeGreaterThan(weightFill(20, 2000));
    expect(weightFill(500, 200)).toBe(1);
    expect([weightFill(0, 200), weightFill(12, 0)]).toEqual([0, 0]);
});
