import { t } from "@intentic/ui/i18n";
import type { IntenticOsPrinter } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { allPages, isSameSheet, optionsOf, pagesIn, sheetsOf, troubleOf } from "./printAnswers";

const A4 = { id: `iso_a4_210x297mm`, name: `A4`, width: 210, height: 297 };
const PRINTER: IntenticOsPrinter = {
    id: `epson`,
    name: `Epson ET-2850`,
    connection: `network`,
    state: `ready`,
    problems: [],
    preferred: true,
    color: true,
    twoSided: true,
    signIn: null,
    papers: [A4],
    supplies: [],
    jobs: [],
};

it.each([
    [`3`, `3`, [3]],
    [` 1-3, 5 `, `1-3,5`, [1, 2, 3, 5]],
    [`1 – 2 ; 4,`, `1-2,4`, [1, 2, 4]],
    [`2 4`, `2,4`, [2, 4]],
    [`4-90`, `4-90`, [4, 5, 6]],
])(`reads the pages %p`, (typed, said, pages) => {
    const read = pagesIn(typed, 6);
    expect([read?.said, [...(read?.pages ?? [])]]).toEqual([said, pages]);
});

it.each([``, `,`, `0`, `3-1`, `7`, `1-`, `one`, `1;;rm`])(`takes %p for no pages of six`, (typed) => {
    expect(pagesIn(typed, 6)).toBeUndefined();
});

it(`tells the printer only what it can do`, () => {
    const all = { printer: PRINTER, copies: 2, pages: allPages(4), isColor: false, isBoth: true, paper: A4, isWide: false };
    expect(optionsOf(all)).toEqual({ printer: `epson`, copies: 2, color: false, sides: `long`, paper: A4.id });
    // A wide page is turned over the edge at its side too.
    expect(optionsOf({ ...all, isWide: true, pages: pagesIn(`2-3`, 4)! })).toMatchObject({ sides: `short`, pages: `2-3` });
    expect(optionsOf({ ...all, isBoth: false }).sides).toBe(`one`);
    const plain: IntenticOsPrinter = { ...PRINTER, color: false, twoSided: false, papers: [] };
    expect(optionsOf({ ...all, printer: plain, copies: 1, paper: undefined })).toEqual({ printer: `epson`, copies: 1 });
});

it(`counts the sheets that come out`, () => {
    expect([sheetsOf(5, 2, false), sheetsOf(5, 2, true)]).toEqual([10, 6]);
});

it(`takes a paper told in inches for the same`, () => {
    const letter = { width: 215.9, height: 279.4, across: false, ground: false };
    expect(isSameSheet(letter, { ...letter, width: 216, height: 279 })).toBe(true);
    expect(isSameSheet(letter, { ...letter, across: true })).toBe(false);
});

it(`says the most urgent that is wrong with a printer, and whether what is sent waits`, () => {
    const says = (more: Partial<IntenticOsPrinter>) => troubleOf(t, { ...PRINTER, ...more });
    expect(says({})).toBeUndefined();
    expect(says({ problems: [`ink-low`] })).toEqual({ says: `Ink or toner is low.`, waits: false });
    expect(says({ state: `stopped`, problems: [`ink-low`, `no-paper`] })).toEqual({
        says: `Out of paper. It prints once there is more.`,
        waits: true,
    });
    expect(says({ state: `stopped`, problems: [`sign-in`, `no-paper`] })).toEqual({
        says: `Needs your name and password. Sign in and it prints.`,
        waits: true,
        signIn: true,
    });
    expect(says({ state: `away`, problems: [`no-paper`] })?.says).toStartWith(`Off or out of reach.`);
    expect(says({ state: `stopped` })?.waits).toBe(true);
});
