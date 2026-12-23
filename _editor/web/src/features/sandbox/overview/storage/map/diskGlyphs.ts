import type { StorageCategoryId } from "@intentic/sandbox-contract/schemas/metrics";

// THE DISK'S GLYPHS: what each kind of space is, as a small object rather than a line icon (2026-12-23: at tile size the
// app's outlined icons were too thin to say anything). Each is a few solid pieces on a 64-unit grid, painted back to
// front by DiskGlyph.vue in the sandbox logo's Glaze look (@intentic/ui logoStyle.ts), lit from above: `back` is
// what stands behind, `face` the piece the eye takes the shape from, `paper` what is lightest, `deep` what is cut in. They name the
// same things as STORAGE_GLYPH's line icons, which the places that take only an icon of the app (a side tab) wear.
// A shape has to hold at 20px, so a gap or a cut is at least 2.5 units.

export type GlyphTone = `back` | `face` | `paper` | `deep`;

export interface GlyphPiece {
    readonly tone: GlyphTone;
    readonly d: string;
    /** Drawn as a round-ended line this thick instead of filled. */
    readonly line?: number;
    /** Turned by degrees about a point: [degrees, x, y]. */
    readonly turn?: readonly [number, number, number];
}
export type DiskGlyph = readonly GlyphPiece[];

const box = (x: number, y: number, w: number, h: number, r: number): string =>
    `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`;
const disc = (x: number, y: number, r: number): string => `M${x - r} ${y}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0z`;
// A four-pointed glint.
const glint = (x: number, y: number, r: number): string => {
    const q = r * 0.18;
    return `M${x} ${y - r}Q${x + q} ${y - q} ${x + r} ${y}Q${x + q} ${y + q} ${x} ${y + r}Q${x - q} ${y + q} ${x - r} ${y}Q${x - q} ${y - q} ${x} ${y - r}Z`;
};
const cog = (teeth: number, outer: number, root: number): string => {
    const step = (2 * Math.PI) / teeth;
    const at = (radius: number, turn: number): string => `${(32 + radius * Math.sin(turn)).toFixed(2)} ${(32 - radius * Math.cos(turn)).toFixed(2)}`;
    const tooth = (index: number): string => {
        const middle = index * step;
        return `${at(root, middle - 0.31 * step)}L${at(outer, middle - 0.19 * step)}A${outer} ${outer} 0 0 1 ${at(outer, middle + 0.19 * step)}L${at(root, middle + 0.31 * step)}A${root} ${root} 0 0 1 `;
    };
    return `M${Array.from({ length: teeth }, (_, index) => tooth(index)).join(``)}${at(root, -0.31 * step)}Z`;
};
// A cube seen from above its corner, `half` as wide each way from x, its top corner at y.
const cube = (x: number, y: number, half: number): readonly GlyphPiece[] => {
    const rise = half / 2;
    const tall = half * 1.1;
    return [
        { tone: `face`, d: `M${x - half} ${y + rise}L${x} ${y + 2 * rise}V${y + 2 * rise + tall}L${x - half} ${y + rise + tall}Z` },
        { tone: `back`, d: `M${x + half} ${y + rise}L${x} ${y + 2 * rise}V${y + 2 * rise + tall}L${x + half} ${y + rise + tall}Z` },
        { tone: `paper`, d: `M${x} ${y}L${x + half} ${y + rise}L${x} ${y + 2 * rise}L${x - half} ${y + rise}Z` },
    ];
};

export const DISK_GLYPHS: Readonly<Record<StorageCategoryId, DiskGlyph>> = {
    // An open folder with a sheet standing in it.
    workspace: [
        { tone: `back`, d: `M7 18.5Q7 12.5 13 12.5H22.6Q25 12.5 26.7 14.2L31 18.5H51Q57 18.5 57 24.5V44H7Z` },
        { tone: `paper`, d: box(14, 23, 36, 20, 2.5) },
        { tone: `face`, d: `M5.6 34.6Q5 30 9.6 30H54.4Q59 30 58.4 34.6L56.5 49.1Q55.8 54.5 50.4 54.5H13.6Q8.2 54.5 7.5 49.1Z` },
    ],
    // Two speech bubbles, the nearer one talking.
    conversations: [
        { tone: `back`, d: `M32 8H50Q58.5 8 58.5 16.5V27Q58.5 35.5 50 35.5V41.4Q50 43.4 48.4 42.2L39.5 35.5H32Q23.5 35.5 23.5 27V16.5Q23.5 8 32 8Z` },
        { tone: `face`, d: `M15 19.5H37Q46.5 19.5 46.5 29V38.5Q46.5 48 37 48H26.8L17.4 56Q15.5 57.5 15.5 55V48H15Q5.5 48 5.5 38.5V29Q5.5 19.5 15 19.5Z` },
        { tone: `deep`, d: `${disc(16, 33.8, 3)}${disc(26, 33.8, 3)}${disc(36, 33.8, 3)}` },
    ],
    // A copy lifted off the original, a branch drawn on it.
    checkouts: [
        { tone: `back`, d: box(21, 6, 35, 41, 6) },
        { tone: `face`, d: box(8, 16, 36, 42, 6) },
        { tone: `deep`, d: `M19.5 29V46M33 33Q33 40.5 19.5 41.5`, line: 3.2 },
        { tone: `deep`, d: `${disc(19.5, 27, 4)}${disc(19.5, 48, 4)}${disc(33, 30, 4)}` },
    ],
    // A clock turned back.
    restorePoints: [
        { tone: `back`, d: `M11.5 29A23 23 0 1 1 20.8 50.8`, line: 5 },
        { tone: `back`, d: `M3.4 30.2Q2 28 4.6 28H18.6Q21.2 28 19.6 30.2L13.2 38.8Q11.6 41 10 38.8Z` },
        { tone: `face`, d: disc(34, 32, 16.5) },
        { tone: `deep`, d: `M34 22V32.6L41 37`, line: 3.6 },
    ],
    // Commits and the branch between them.
    repositories: [
        { tone: `back`, d: `M19 16V48M46 22Q46 35 32 35.5Q19 36 19 46`, line: 5 },
        { tone: `face`, d: `${disc(19, 14, 8.5)}${disc(19, 50, 8.5)}${disc(46, 18, 8.5)}` },
        { tone: `deep`, d: `${disc(19, 14, 3.2)}${disc(19, 50, 3.2)}${disc(46, 18, 3.2)}` },
    ],
    engines: [
        { tone: `back`, d: `M32 18V9`, line: 3.6 },
        { tone: `paper`, d: disc(32, 8, 4.2) },
        { tone: `back`, d: `${box(4, 28, 9, 16, 3.5)}${box(51, 28, 9, 16, 3.5)}` },
        { tone: `face`, d: box(9, 15, 46, 40, 13) },
        { tone: `deep`, d: box(15.5, 23.5, 33, 18, 9) },
        { tone: `paper`, d: `${disc(25, 32.5, 3.8)}${disc(39, 32.5, 3.8)}` },
        { tone: `deep`, d: `M27 48.4H37`, line: 2.8 },
    ],
    // A glass over a page of lines.
    indexes: [
        { tone: `back`, d: box(7, 6, 37, 47, 6) },
        { tone: `paper`, d: `M15 16.5H36M15 25H22M15 33.5H19M15 42H22`, line: 3.2 },
        { tone: `face`, d: `M46.5 46.5L55.5 55.5`, line: 7.5 },
        { tone: `face`, d: disc(37.5, 37.5, 15.5) },
        { tone: `deep`, d: disc(37.5, 37.5, 10) },
        { tone: `paper`, d: `M31.6 37A6 6 0 0 1 37 31.6`, line: 2.8 },
    ],
    extensions: [
        {
            tone: `face`,
            d: `M14 18.5H22.6A7.2 7.2 0 1 1 33.4 18.5H41.5Q46.5 18.5 46.5 23.5V31.6A7.2 7.2 0 1 1 46.5 42.4V51.5Q46.5 56.5 41.5 56.5H33.2A6.4 6.4 0 1 0 22.8 56.5H14Q9 56.5 9 51.5V42.2A6.4 6.4 0 1 0 9 31.8V23.5Q9 18.5 14 18.5Z`,
        },
    ],
    // A ship under containers.
    docker: [
        { tone: `back`, d: `${box(8, 26, 8.8, 8.8, 1.6)}${box(28, 26, 8.8, 8.8, 1.6)}${box(18, 16, 8.8, 8.8, 1.6)}${box(28, 6, 8.8, 8.8, 1.6)}` },
        { tone: `paper`, d: `${box(18, 26, 8.8, 8.8, 1.6)}${box(38, 26, 8.8, 8.8, 1.6)}${box(28, 16, 8.8, 8.8, 1.6)}` },
        { tone: `face`, d: `M6.2 36.8H49Q51.5 36.8 52.6 34.4Q54.4 30.4 58.8 30.6Q60.8 30.8 60.2 33Q55 57 33 57H26Q6 57 4 39.6Q3.7 36.8 6.2 36.8Z` },
        { tone: `deep`, d: `${disc(17, 45.5, 2.4)}${disc(27, 45.5, 2.4)}${disc(37, 45.5, 2.4)}` },
    ],
    state: [
        { tone: `face`, d: cog(8, 27, 20.5) },
        { tone: `deep`, d: disc(32, 32, 9.5) },
        { tone: `paper`, d: disc(32, 32, 4.5) },
    ],
    // A file nothing answers for.
    other: [
        { tone: `face`, d: `M17 5H37L52 20V53Q52 59 46 59H17Q11 59 11 53V11Q11 5 17 5Z` },
        { tone: `paper`, d: `M37 5L52 20H42Q37 20 37 15Z` },
        { tone: `deep`, d: `M24.5 31Q24.5 25.5 31.3 25.5Q38.3 25.5 38.3 31Q38.3 34.4 34.6 36.3Q31.4 38 31.4 41.5`, line: 4.4 },
        { tone: `deep`, d: disc(31.4, 49, 2.9) },
    ],
    trash: [
        { tone: `back`, d: `M24 13V10.5Q24 6.5 28 6.5H36Q40 6.5 40 10.5V13`, line: 4 },
        { tone: `face`, d: `M12.5 23H51.5L48.6 52.2Q48 58 42.2 58H21.8Q16 58 15.4 52.2Z` },
        { tone: `paper`, d: box(7, 12.5, 50, 8.5, 4) },
        { tone: `deep`, d: `M24 31L25 49.5M32 31V49.5M40 31L39 49.5`, line: 3.4 },
    ],
    // A floppy disk: what was, kept.
    backups: [
        { tone: `face`, d: `M13 7H44.5Q46.6 7 48 8.4L55.6 16Q57 17.4 57 19.5V51Q57 57 51 57H13Q7 57 7 51V13Q7 7 13 7Z` },
        { tone: `deep`, d: `M18 7H43V20.5Q43 23.5 40 23.5H21Q18 23.5 18 20.5Z` },
        { tone: `paper`, d: box(33.5, 10, 5.5, 9.5, 1.5) },
        { tone: `paper`, d: `M18 33H46Q49 33 49 36V57H15V36Q15 33 18 33Z` },
        { tone: `deep`, d: `M22 41.5H42M22 49H34`, line: 3 },
    ],
    exports: [
        { tone: `face`, d: `M17.5 45Q5 45 5 33.8Q5 24.4 14.4 22.8Q16.6 8.5 31 8.5Q43 8.5 46.6 20Q59 21 59 32.8Q59 45 46.5 45Z` },
        { tone: `deep`, d: `M32 25V55M21.5 46L32 56L42.5 46`, line: 5.6 },
    ],
    // A picture, new.
    artifacts: [
        { tone: `paper`, d: box(5, 13, 50, 43, 7) },
        { tone: `deep`, d: box(10, 18, 40, 33, 3) },
        { tone: `face`, d: `M10 45.5L21.5 32Q23.3 30 25.1 32L32.5 40.5L36.6 36.4Q38.4 34.6 40.2 36.4L50 46V48Q50 51 47 51H13Q10 51 10 48Z` },
        { tone: `paper`, d: disc(33.5, 26.5, 3.8) },
        { tone: `face`, d: glint(50.5, 14.5, 12) },
    ],
    browserCaptures: [
        { tone: `back`, d: `M22.4 13Q23.8 10.5 26.6 10.5H37.4Q40.2 10.5 41.6 13L46 21H18Z` },
        { tone: `face`, d: box(5, 18, 54, 38, 9) },
        { tone: `deep`, d: disc(32, 37, 14) },
        { tone: `face`, d: disc(32, 37, 9.4) },
        { tone: `deep`, d: disc(32, 37, 6) },
        { tone: `paper`, d: `${disc(28.6, 33.4, 2.7)}${box(46.5, 24, 7, 5, 2.4)}` },
    ],
    browserProfiles: [
        { tone: `face`, d: `M44 44L50.5 37.5M51.5 51.5L57 46`, line: 6 },
        { tone: `face`, d: `M30 30L54 54`, line: 7 },
        { tone: `face`, d: disc(22, 22, 16.5) },
        { tone: `deep`, d: disc(18.5, 18.5, 6) },
    ],
    // A chip with a glint of thought.
    modelWeights: [
        { tone: `back`, d: `M21 6V58M32 6V58M43 6V58M6 21H58M6 32H58M6 43H58`, line: 4.2 },
        { tone: `face`, d: box(11, 11, 42, 42, 9) },
        { tone: `deep`, d: box(19.5, 19.5, 25, 25, 5.5) },
        { tone: `paper`, d: glint(32, 32, 10) },
    ],
    // A wrench crossed over a screwdriver.
    toolCaches: [
        { tone: `paper`, d: `M29.4 6Q29.4 4 31 4H33Q34.6 4 34.6 6L34 33H30Z`, turn: [-45, 32, 32] },
        { tone: `back`, d: `M25.5 37Q25.5 32 30 32H34Q38.5 32 38.5 37V54Q38.5 61 32 61Q25.5 61 25.5 54Z`, turn: [-45, 32, 32] },
        {
            tone: `face`,
            d: `M27 27A13 13 0 0 1 26.8 2.6Q27.4 2.4 27.4 3.4V13.2L32 16.6L36.6 13.2V3.4Q36.6 2.4 37.2 2.6A13 13 0 0 1 37 27V56A5 5 0 0 1 27 56Z`,
            turn: [45, 32, 32],
        },
    ],
    logs: [
        { tone: `face`, d: box(5, 9, 54, 47, 8) },
        { tone: `deep`, d: box(10, 20, 44, 31, 4) },
        { tone: `deep`, d: `${disc(13.2, 14.6, 2)}${disc(20, 14.6, 2)}${disc(26.8, 14.6, 2)}` },
        { tone: `paper`, d: `M18 28.5L26 35.5L18 42.5M31 43H42.5`, line: 4.2 },
    ],
    // A page being scribbled on.
    scratch: [
        { tone: `face`, d: box(7, 7, 38, 50, 6) },
        { tone: `deep`, d: `M15.5 18.5H36.5M15.5 27.5H31M15.5 36.5H24`, line: 3.4 },
        { tone: `back`, d: `M37.5 9Q37.5 5.5 41 5.5H44Q47.5 5.5 47.5 9V14H37.5Z`, turn: [42, 42.5, 32] },
        { tone: `paper`, d: `M37.5 14H47.5V45L43.6 53.6Q42.5 56 41.4 53.6L37.5 45Z`, turn: [42, 42.5, 32] },
    ],
    // A parcel, taped.
    packageStores: [
        { tone: `face`, d: `M6.5 19.5L32 32V60L9.3 48.9Q6.5 47.5 6.5 44.4Z` },
        { tone: `back`, d: `M57.5 19.5L32 32V60L54.7 48.9Q57.5 47.5 57.5 44.4Z` },
        { tone: `paper`, d: `M30 5.6Q32 4.6 34 5.6L57.5 19.5L32 32L6.5 19.5Z` },
        { tone: `deep`, d: `M18.6 12.6L44.6 25.8V35`, line: 4 },
    ],
    // A mallet, bound at both ends.
    buildCaches: [
        { tone: `back`, d: `M27.6 22H36.4V57.5Q36.4 62 32 62Q27.6 62 27.6 57.5Z`, turn: [45, 32, 32] },
        { tone: `face`, d: box(9, 3, 46, 21, 5), turn: [45, 32, 32] },
        { tone: `deep`, d: `M18.5 3.8V23.2M45.5 3.8V23.2`, line: 3, turn: [45, 32, 32] },
    ],
    buildOutputs: [...cube(17.6, 28.5, 13.6), ...cube(46.4, 28.5, 13.6), ...cube(32, 3.5, 13.6)],
    // Books on a shelf, one leaning.
    references: [
        { tone: `back`, d: box(6, 11, 13, 45, 2.6) },
        { tone: `face`, d: box(20.5, 6, 14, 50, 2.6) },
        { tone: `paper`, d: box(39, 12, 12.5, 44.4, 2.6), turn: [-15, 45, 56] },
        { tone: `paper`, d: `M10.2 20H14.8M10.2 47H14.8`, line: 2.8 },
        { tone: `deep`, d: `M25 15H30M25 47H30M25 21.5H30`, line: 2.8 },
        { tone: `deep`, d: `M43 21H47.5M43 47H47.5`, line: 2.8, turn: [-15, 45, 56] },
    ],
};
