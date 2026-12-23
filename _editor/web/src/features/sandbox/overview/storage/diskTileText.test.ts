import { tileText, type TileRoom } from "./diskTileText";

// What a tile of the disk map says as it runs out of room: never a size cut short, and a name wrapped before it is cut.

const room = (over: Partial<TileRoom>): TileRoom => ({ width: 8, height: 8, name: 5, longestWord: 4, size: 2, ...over });

describe(`tileText`, () => {
    it(`stands the glyph over the name over the size where there is height for all three`, () => {
        expect(tileText(room({}))).toEqual({ kind: `tall`, glyph: true, lines: 1 });
    });

    it(`gives the name a second line before cutting it, and gives up the glyph for that line on a lower tile`, () => {
        expect(tileText(room({ width: 5.25 }))).toEqual({ kind: `tall`, glyph: true, lines: 2 });
        expect(tileText(room({ width: 5.25, height: 4.2 }))).toEqual({ kind: `stacked`, glyph: false, lines: 2 });
    });

    it(`cuts a name whose longest word would not fit a line of its own`, () => {
        expect(tileText(room({ width: 4.5 }))).toMatchObject({ kind: `tall`, lines: 1 });
    });

    it(`sets the glyph beside the name on a low tile only where both fit`, () => {
        expect(tileText(room({ height: 3.5 }))).toEqual({ kind: `stacked`, glyph: true, lines: 1 });
        expect(tileText(room({ height: 2.8, width: 6 }))).toEqual({ kind: `stacked`, glyph: false, lines: 1 });
    });

    it(`puts name and size on one line where it is lower still`, () => {
        expect(tileText(room({ height: 1.75, width: 12 }))).toEqual({ kind: `line`, glyph: true, lines: 1 });
        expect(tileText(room({ height: 1.75, width: 8.25 }))).toEqual({ kind: `line`, glyph: false, lines: 1 });
    });

    it(`keeps the glyph alone where no size fits, and says nothing on a sliver`, () => {
        expect(tileText(room({ width: 2 }))).toMatchObject({ kind: `glyph` });
        expect(tileText(room({ width: 0.5 }))).toMatchObject({ kind: `none`, glyph: false });
    });
});
