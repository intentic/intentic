import { tileText, type TileRoom } from "./diskTileText";

// What a tile of the disk map says as it runs out of room: never a size cut short, and a name wrapped before it is cut.

// "Restore points" as the map draws it: two words and the space between them.
const room = (over: Partial<TileRoom> = {}): TileRoom => ({ width: 12, height: 12, name: 5, words: [2.7, 2.1], size: 2, ...over });

describe(`tileText`, () => {
    it(`stands the glyph over the name over the size, all a step larger on a roomy tile`, () => {
        expect(tileText(room())).toEqual({ kind: `tall`, glyph: 1.75, lines: 1, large: true, shift: 0 });
        expect(tileText(room({ height: 5 }))).toEqual({ kind: `tall`, glyph: 1.375, lines: 1, large: false, shift: 0 });
    });

    it(`gives the name a second line before cutting it`, () => {
        expect(tileText(room({ width: 5 }))).toMatchObject({ kind: `tall`, lines: 2 });
    });

    it(`cuts a name of one long word, and one that would need a third line, at the smaller size`, () => {
        expect(tileText(room({ width: 5, words: [5] }))).toMatchObject({ kind: `tall`, lines: 1, large: false });
        expect(tileText(room({ width: 5, name: 9, words: [2.8, 2.8, 2.8] }))).toMatchObject({ kind: `tall`, lines: 1, large: false });
    });

    it(`sets the glyph beside the words on a low tile, and leaves it out where the name would be cut for it`, () => {
        expect(tileText(room({ height: 3.5 }))).toMatchObject({ kind: `beside`, glyph: 1.375, lines: 1 });
        expect(tileText(room({ height: 3.9, width: 6.2 }))).toMatchObject({ kind: `beside`, lines: 2 });
        expect(tileText(room({ height: 2.8, width: 6 }))).toMatchObject({ kind: `stacked`, glyph: 0, lines: 1 });
    });

    it(`puts name and size on one line where it is lower still, with the glyph only where all three fit`, () => {
        expect(tileText(room({ height: 1.75 }))).toMatchObject({ kind: `line`, glyph: 1.125 });
        expect(tileText(room({ height: 1.75, width: 8.5 }))).toMatchObject({ kind: `line`, glyph: 0 });
    });

    it(`keeps the glyph alone where no size fits, and says nothing on a sliver`, () => {
        expect(tileText(room({ width: 2 }))).toMatchObject({ kind: `glyph`, glyph: 1.375 });
        expect(tileText(room({ width: 0.5 }))).toMatchObject({ kind: `none`, glyph: 0 });
    });

    it(`moves its words off an edge that would run through them, up or down, whichever is nearer`, () => {
        // Words from 2.25 to 4.25 on this tile: glyph over name over size at the smaller step.
        const lifted = tileText(room({ height: 5, surface: { from: 4.1, to: 4.5 } }));
        expect(lifted).toMatchObject({ kind: `tall`, large: false });
        expect(lifted.shift).toBeCloseTo(-0.15);
        const sunk = tileText(room({ height: 5.4, surface: { from: 1.9, to: 2.5 } }));
        expect(sunk.shift).toBeCloseTo(0.25);
    });

    it(`stands the glyph beside the words where that clears the edge and the tall layout cannot`, () => {
        expect(tileText(room({ height: 5, surface: { from: 3.6, to: 4 } }))).toMatchObject({ kind: `beside`, glyph: 1.375 });
    });

    it(`stays as it is when clear already, or when nothing has the room to move`, () => {
        const still = tileText(room());
        expect(tileText(room({ surface: { from: 10.5, to: 11 } }))).toEqual(still);
        expect(tileText(room({ height: 2.8, width: 6, surface: { from: 1, to: 1.7 } })).shift).toBe(0);
    });
});
