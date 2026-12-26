import { aheadOrder } from "./aheadOrder";

/* Which rows are read before they are pressed: around the open file, then the top of the list and the heaviest in turn. */

interface Row {
    readonly path: string;
    readonly added: number;
}
const row = (path: string, added = 1): Row => ({ path, added });
const weight = ({ added }: Row): number => added;
const paths = (rows: readonly Row[]): string[] => rows.map(({ path }) => path);

describe(`aheadOrder`, () => {
    it(`takes the top of the list and the largest changes in turn`, () => {
        const rows = [row(`a`, 1), row(`b`, 2), row(`c`, 3), row(`d`, 90), row(`e`, 80)];

        expect(paths(aheadOrder(rows, { weight, limit: 10 }))).toEqual([`a`, `d`, `b`, `e`, `c`]);
    });

    it(`starts at the open file and reads on from it, before anything else`, () => {
        const rows = [row(`a`, 50), row(`b`), row(`c`), row(`d`), row(`e`), row(`f`), row(`g`)];

        expect(paths(aheadOrder(rows, { open: 3, weight, limit: 10 }))).toEqual([`d`, `e`, `f`, `c`, `g`, `a`, `b`]);
    });

    it(`goes past neither end of the list from an open file at its edge`, () => {
        const rows = [row(`a`), row(`b`), row(`c`)];

        expect(paths(aheadOrder(rows, { open: 2, weight, limit: 10 }))).toEqual([`c`, `b`, `a`]);
    });

    it(`names every row once and stops at the limit`, () => {
        const rows = Array.from({ length: 50 }, (_, index) => row(`f${index}`, index % 7));

        expect(new Set(aheadOrder(rows, { open: 4, weight, limit: 100 })).size).toBe(50);
        expect(aheadOrder(rows, { open: 4, weight, limit: 12 })).toHaveLength(12);
    });
});
