import { toCell, toRows } from "./sheetCells";

/* The parser hands back JS values, and this is the step that decides what the reader sees. */

describe(`toCell`, () => {
    it.each([
        [0, 0],
        [false, false],
        // Rendering the string "null" down a column of holes is the classic version of this bug.
        [null, null],
        [undefined, null],
        [new Date(Date.UTC(2026, 0, 15)), `2026-01-15`],
        [new Date(Date.UTC(2026, 5, 2, 14, 30, 5)), `2026-06-02 14:30:05`],
        // Losing one odd cell is a bad preview; throwing would lose the whole sheet.
        [{ toString: () => `odd` }, `odd`],
    ])(`shows %p as %p`, (value, shown) => {
        expect(toCell(value)).toBe(shown);
    });
});
describe(`toRows`, () => {
    it(`converts a ragged sheet cell by cell, preserving row lengths`, () => {
        const rows = toRows([[`Name`, `Qty`, `When`], [`Widget`, 3, new Date(Date.UTC(2026, 0, 15))], [`Gadget`, null], []]);
        expect(rows).toEqual([[`Name`, `Qty`, `When`], [`Widget`, 3, `2026-01-15`], [`Gadget`, null], []]);
    });
});
