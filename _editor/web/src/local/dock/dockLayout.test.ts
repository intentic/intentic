import { dockWidth, edgesOf, grown, placeAt, TILE, tileSize } from "./dockLayout";

const SCREEN = 1600;

describe(`the dock's own measures`, () => {
    it(`has everything at its full size while there is room, and smaller for as much as there is not`, () => {
        expect(tileSize([7, 4], SCREEN)).toBe(TILE);
        const many = [12, 12, 12];
        const size = tileSize(many, SCREEN);
        expect(size).toBeLessThan(TILE);
        expect(dockWidth(many, size)).toBeLessThanOrEqual(SCREEN);
        expect(tileSize([200], SCREEN)).toBeGreaterThan(0);
    });

    it(`stands one resource beside the other, further apart than the things in one`, () => {
        const [[first = 0, second = 0] = [], [third = 0] = []] = edgesOf([2, 1], TILE);
        expect(third - second).toBeGreaterThan(second - first);
        expect(third + TILE + first).toBe(dockWidth([2, 1], TILE));
    });

    it(`has what is under the pointer largest, and leaves it there`, () => {
        const groups = [4, 3];
        const edges = edgesOf(groups, TILE);
        const at = (edges[0]?.[2] ?? 0) + TILE / 4;
        const { sizes, shift } = grown(groups, TILE, at);
        const all = sizes.flat();
        expect(all[2]).toBe(Math.max(...all));
        // As it is drawn: in the middle of where it stood, moved by the shift, everything before it larger too.
        const wider = all.reduce((sum, size) => sum + size - TILE, 0);
        const left = (edges[0]?.[2] ?? 0) - wider / 2 + shift + (all[0] ?? 0) + (all[1] ?? 0) - 2 * TILE;
        expect((at - left) / (all[2] ?? 1)).toBeCloseTo(1 / 4, 5);
    });

    it(`has nothing larger where no pointer is, or far from it`, () => {
        expect(grown([3], TILE, undefined)).toEqual({ sizes: [[TILE, TILE, TILE]], shift: 0 });
        expect(grown([3], TILE, 5000)).toEqual({ sizes: [[TILE, TILE, TILE]], shift: 0 });
    });

    it(`gives what is let go of the place after each whose middle it is past`, () => {
        const groups = [3, 3];
        const width = dockWidth(groups, TILE);
        expect(placeAt(groups, TILE, -50)).toBe(0);
        expect(placeAt(groups, TILE, width / 2)).toBe(1);
        expect(placeAt(groups, TILE, width + 50)).toBe(2);
        expect(placeAt([], TILE, 10)).toBe(0);
    });
});
