import { tileText, type TileRoom } from "./diskTileText";

// What a tile of the disk map says as it runs out of room: never a size cut short, and a name wrapped before it is cut.

// "Restore points" as the map draws it: two words and the space between them.
const room = (over: Partial<TileRoom> = {}): TileRoom => ({ width: 12, height: 12, name: 5, words: [2.7, 2.1], size: 2, ...over });

describe(`tileText`, () => {
    it(`stands a large glyph over larger words on a roomy tile, up to the most it is drawn at`, () => {
        expect(tileText(room())).toMatchObject({ kind: `tall`, glyph: 4.25, lines: 1, large: true });
        expect(tileText(room({ width: 8 }))).toMatchObject({ kind: `tall`, large: true });
        expect(tileText(room({ width: 8 })).glyph).toBeLessThan(4.25);
    });

    it(`draws a smaller glyph and the smaller words where a lower tile still holds all three`, () => {
        const { glyph, ...text } = tileText(room({ width: 8, height: 5.5 }));
        expect(text).toMatchObject({ kind: `tall`, lines: 1, large: false });
        expect(glyph).toBeCloseTo(2.125);
    });

    it(`gives the name a second line before cutting it`, () => {
        expect(tileText(room({ width: 5 }))).toMatchObject({ kind: `tall`, lines: 2 });
    });

    it(`cuts a name of one long word, and one that would need a third line`, () => {
        expect(tileText(room({ width: 5, words: [5] }))).toMatchObject({ kind: `tall`, lines: 1, large: false });
        expect(tileText(room({ width: 5, name: 9, words: [2.8, 2.8, 2.8] }))).toMatchObject({ kind: `tall`, lines: 1, large: false });
    });

    it(`sets the glyph beside the words on a low tile, and leaves it out where the name would be cut for it`, () => {
        expect(tileText(room({ height: 3.5, width: 11 }))).toMatchObject({ kind: `beside`, glyph: 2.5, lines: 1 });
        expect(tileText(room({ height: 3.9, width: 6.5 }))).toMatchObject({ kind: `beside`, lines: 2 });
        expect(tileText(room({ height: 2.8, width: 6 }))).toMatchObject({ kind: `stacked`, glyph: 0 });
    });

    it(`puts name and size on one line where it is lower still, with the glyph only where all three fit`, () => {
        expect(tileText(room({ height: 2.6 }))).toMatchObject({ kind: `line`, glyph: 1.75 });
        expect(tileText(room({ height: 2 }))).toMatchObject({ kind: `line`, glyph: 1.25 });
        expect(tileText(room({ height: 1.75, width: 8.5 }))).toMatchObject({ kind: `line`, glyph: 0 });
    });

    it(`keeps the glyph alone where no size fits, and says nothing on a sliver`, () => {
        expect(tileText(room({ width: 2 }))).toMatchObject({ kind: `glyph`, glyph: 1.625 });
        expect(tileText(room({ width: 0.5 }))).toMatchObject({ kind: `none`, glyph: 0 });
    });

    it(`lifts its words over a surface that would run through them, the glyph above them giving up the room`, () => {
        const still = tileText(room({ width: 8, height: 6 }));
        const lifted = tileText(room({ width: 8, height: 6, surface: { from: 5.2, to: 5.9 } }));
        expect(lifted).toMatchObject({ kind: `tall`, shift: 0 });
        // The words' foot, half a rem from the tile's, now stands on the surface's highest reach.
        expect(still.glyph - lifted.glyph).toBeCloseTo(0.3);
    });

    it(`sinks them under a surface near the top`, () => {
        const { kind, shift } = tileText(room({ height: 3.4, width: 5, surface: { from: 0.1, to: 0.8 } }));
        expect(kind).toBe(`stacked`);
        expect(shift).toBeCloseTo(0.425);
    });

    it(`leaves them where they are clear of it already, and where there is no room to move`, () => {
        const still = tileText(room());
        expect(tileText(room({ surface: { from: 10.5, to: 11.2 } }))).toEqual(still);
        expect(tileText(room({ height: 2.8, width: 6, surface: { from: 1, to: 1.7 } })).shift).toBe(0);
    });

    it(`says how far across it writes, which is never past the tile`, () => {
        expect(tileText(room()).reach).toBeCloseTo(0.625 + 5 * 1.19);
        for (const width of [2, 3.5, 5, 6.5, 8, 12]) {
            for (const height of [1.5, 3, 4, 6, 12]) {
                expect(tileText(room({ width, height })).reach).toBeLessThanOrEqual(width);
            }
        }
    });
});
