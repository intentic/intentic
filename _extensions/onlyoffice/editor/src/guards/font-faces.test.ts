// SPDX-License-Identifier: AGPL-3.0-only
import { completeFamilyFaces, installFamilyFacesFix, type CatalogFamily } from "./font-faces.js";

// The catalog completion against rows shaped like the bundle's own AllFonts.js: an alias that names only its
// substitute's regular face takes that substitute's styled faces, and nothing else in the catalog moves.

// A row as AllFonts.js writes it: name, then file and face index for regular, italic, bold and bold italic.
const row = (name: string, ...faces: number[]): CatalogFamily & { Name: string } => {
    const [indexR = -1, faceIndexR = -1, indexI = -1, faceIndexI = -1, indexB = -1, faceIndexB = -1, indexBI = -1, faceIndexBI = -1] = faces;
    return { Name: name, indexR, faceIndexR, indexI, faceIndexI, indexB, faceIndexB, indexBI, faceIndexBI };
};

const faces = (family: CatalogFamily): number[] => [
    family.indexR,
    family.faceIndexR,
    family.indexI,
    family.faceIndexI,
    family.indexB,
    family.faceIndexB,
    family.indexBI,
    family.faceIndexBI,
];

const carlito = (): CatalogFamily => row(`Carlito`, 115, 0, 114, 0, 112, 0, 113, 0);

test.each<[string, CatalogFamily, unknown[], number, number[]]>([
    [`an alias naming only the regular face takes its owner's styled ones, past holes and foreign entries`, row(`Calibri`, 115, 0), [undefined, null, { Name: `odd` }, carlito()], 3, [115, 0, 114, 0, 112, 0, 113, 0]],
    [`only the faces it lacks are filled`, row(`Comic Sans MS`, 51, 0, -1, -1, 50, 0), [row(`DejaVu Sans`, 51, 0, 119, 0, 49, 0, 117, 0)], 2, [51, 0, 119, 0, 50, 0, 117, 0]],
    [`faces of one file are told apart by their index`, row(`AR PL UKai CN`, 106, 0), [row(`AR PL UKai TW`, 106, 2, -1, -1, 107, 0)], 0, [106, 0, -1, -1, -1, -1, -1, -1]],
    [`nothing is filled where the owners disagree on a style`, row(`Alias`, 10, 0), [row(`One`, 10, 0, -1, -1, 11, 0), row(`Other`, 10, 0, -1, -1, 12, 0)], 0, [10, 0, -1, -1, -1, -1, -1, -1]],
])(`%s`, (_what, family, others, filled, after) => {
    expect(completeFamilyFaces([family, ...others])).toBe(filled);
    expect(faces(family)).toEqual(after);
});

describe(`installFamilyFacesFix`, () => {
    it(`waits for the catalog, then completes it once`, () => {
        const win: { AscFonts?: { g_font_infos?: unknown } } = {};
        expect(installFamilyFacesFix(win)).toBe(false);
        const calibri = row(`Calibri`, 115, 0);
        win.AscFonts = { g_font_infos: [calibri, carlito()] };
        expect(installFamilyFacesFix(win)).toBe(true);
        expect(calibri.indexBI).toBe(113);
        // A second pass over the same catalog leaves a face set after the first one as it is.
        calibri.indexBI = 7;
        expect(installFamilyFacesFix(win)).toBe(true);
        expect(calibri.indexBI).toBe(7);
    });
});
