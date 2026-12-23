import { StorageCategoryIdSchema } from "@intentic/sandbox-contract/schemas/metrics";
import { DISK_GLYPHS } from "./diskGlyphs";

// Every kind of space has an object of its own, drawn as something: a category added to the contract without one, or one
// whose path came out broken, would be an empty corner on its tile.

describe(`DISK_GLYPHS`, () => {
    it.each(StorageCategoryIdSchema.options)(`draws %s, from a piece the eye takes its shape from`, (id) => {
        const pieces = DISK_GLYPHS[id];
        expect(pieces.some((piece) => piece.tone === `face` || piece.tone === `paper`)).toBe(true);
        for (const { d } of pieces) {
            expect(d).toMatch(/^M/);
            expect(d).not.toMatch(/NaN|undefined|Infinity/);
        }
    });

    it(`gives no two of them the same drawing`, () => {
        const drawings = Object.values(DISK_GLYPHS).map((pieces) => pieces.map((piece) => piece.d).join(` `));
        expect(new Set(drawings).size).toBe(drawings.length);
    });
});
