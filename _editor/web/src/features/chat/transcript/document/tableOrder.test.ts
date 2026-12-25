import { isNumeric, nextOrder, orderedRows } from "./tableOrder";

// How a document's table is ordered by its reader: the first press reads a column the way it is looked at.

const table = {
    rows: [
        [`electron 10`, 98.4, `7.1 s`],
        [`esbuild`, 9.8, null],
        [`Electron 9`, null, `12 s`],
    ],
};
const firsts = (rows: typeof table.rows | ReturnType<typeof orderedRows>): readonly unknown[] => rows.map(([first]) => first);

it(`reads a column of numbers, some of them missing, as numbers, and one with a word in it as words`, () => {
    expect([0, 1, 2].map((column) => isNumeric(table, column))).toEqual([false, true, false]);
    expect(isNumeric({ rows: [[null], [null]] }, 0)).toBe(false);
});

it(`orders numbers biggest first and words from A, then the other way, then as they were written`, () => {
    const numbers = nextOrder(table, undefined, 1);
    expect(numbers).toEqual({ column: 1, down: true });
    expect(nextOrder(table, numbers, 1)).toEqual({ column: 1, down: false });
    expect(nextOrder(table, { column: 1, down: false }, 1)).toBeUndefined();
    // Another column starts over.
    expect(nextOrder(table, numbers, 0)).toEqual({ column: 0, down: false });
});

it(`keeps a row with nothing in the column last whichever way it goes, and counts numbers inside words`, () => {
    expect(firsts(orderedRows(table, { column: 1, down: true }))).toEqual([`electron 10`, `esbuild`, `Electron 9`]);
    expect(firsts(orderedRows(table, { column: 1, down: false }))).toEqual([`esbuild`, `electron 10`, `Electron 9`]);
    expect(firsts(orderedRows(table, { column: 0, down: false }))).toEqual([`Electron 9`, `electron 10`, `esbuild`]);
    expect(orderedRows(table, undefined)).toBe(table.rows);
});
