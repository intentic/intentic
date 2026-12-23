// How a tile of the disk map says what it is, by the room it has (DiskMap.vue draws it, DiskTileFace.vue lays it out):
// its glyph over its name over its size, a step larger on a roomy tile; the glyph beside the two where the tile is low;
// name over size alone; one line where it is lower still; the glyph alone; nothing, the hover still saying it all. A name
// takes a second line before anything of it is cut, and the glyph goes before the name does. Pure, so each step down is
// tested.

export interface TileText {
    readonly kind: `tall` | `beside` | `stacked` | `line` | `glyph` | `none`;
    /** How large the glyph is drawn, in rems; 0 where there is none. */
    readonly glyph: number;
    readonly lines: 1 | 2;
    /** The words a step larger. */
    readonly large: boolean;
    /** How far down from its place all of it is moved to keep its words clear of the fill's edge; up is negative. */
    readonly shift: number;
}

/** The tile inside its seams, and its words as drawn, all in rems, so they follow the interface scale. */
export interface TileRoom {
    readonly width: number;
    readonly height: number;
    /** The name on one line, and each word of it, which say where it breaks. */
    readonly name: number;
    readonly words: readonly number[];
    readonly size: number;
    /** The stretch of its height the edge of its fill passes through (diskFluid.ts fluidBand), where it holds one. */
    readonly surface?: { readonly from: number; readonly to: number };
}

// The face's own measures: its padding on a roomy tile (p-2.5) and on any other (px-2, and py-2 or, low, py-1.5), a line
// of either text (leading-4) and of the larger name (leading-5), the gap between glyph and words (gap-2, gap-1.5), how
// much wider the larger name runs (text-sm over text-xs, and a hair for rounding), the least of a name worth cutting
// short, and the glyph's three sizes: on a roomy tile, with words otherwise, and in a line of them.
const LARGE_PAD = 0.625;
const PAD = 0.5;
const LOW_PAD = 0.375;
const LINE = 1;
const LARGE_LINE = 1.25;
const LARGE = 1.19;
const LARGE_GAP = 0.5;
const GAP = 0.375;
const NAME = 2.5;
const LARGE_GLYPH = 1.75;
const GLYPH = 1.375;
const LINE_GLYPH = 1.125;

const plain = { glyph: 0, lines: 1, large: false, shift: 0 } as const;

// The width a name needs set in two lines, broken where that makes the wider of them narrowest.
const twoLines = ({ name, words }: TileRoom): number => {
    const space = words.length > 1 ? Math.max(0, (name - words.reduce((total, word) => total + word, 0)) / (words.length - 1)) : 0;
    const run = (part: readonly number[]): number => part.reduce((total, word) => total + word, 0) + space * (part.length - 1);
    return Math.min(name, ...words.slice(1).map((_, index) => Math.max(run(words.slice(0, index + 1)), run(words.slice(index + 1)))));
};

// How many lines the name takes in this width, or none where even two would cut it.
const linesIn = (room: TileRoom, width: number, scale = 1): 1 | 2 | undefined =>
    room.name * scale <= width ? 1 : twoLines(room) * scale <= width ? 2 : undefined;

const over = (room: TileRoom, large: boolean): TileText | undefined => {
    const inner = room.width - 2 * (large ? LARGE_PAD : PAD);
    const lines = linesIn(room, inner, large ? LARGE : 1);
    // The larger words are for a tile they fit: a name that has to be cut is cut at the smaller size.
    if (inner < Math.max(room.size, NAME) || (large && lines === undefined)) {
        return undefined;
    }
    const text: TileText = { kind: `tall`, glyph: large ? LARGE_GLYPH : GLYPH, lines: lines ?? 1, large, shift: 0 };
    return room.height >= wordsAt(text, room.height)[1] + (large ? LARGE_PAD : PAD) ? text : undefined;
};

const beside = (room: TileRoom): TileText | undefined => {
    const inner = room.width - 2 * PAD - GLYPH - LARGE_GAP;
    const lines = linesIn(room, inner);
    return lines !== undefined && inner >= room.size && room.height >= (lines + 1) * LINE + 2 * LOW_PAD ? { ...plain, kind: `beside`, glyph: GLYPH, lines } : undefined;
};

const stacked = (room: TileRoom): TileText | undefined => {
    const inner = room.width - 2 * PAD;
    const lines = room.height >= 3 * LINE + 2 * LOW_PAD ? (linesIn(room, inner) ?? 1) : 1;
    return inner >= Math.max(room.size, NAME) && room.height >= (lines + 1) * LINE + 2 * LOW_PAD ? { ...plain, kind: `stacked`, lines } : undefined;
};

const inLine = ({ width, height, name, size }: TileRoom): TileText | undefined => {
    const inner = width - 2 * PAD;
    if (height < LINE + 0.25 || inner < NAME + GAP + size) {
        return undefined;
    }
    return { ...plain, kind: `line`, glyph: inner >= LINE_GLYPH + GAP + name + GAP + size ? LINE_GLYPH : 0 };
};

const alone = ({ width, height }: TileRoom): TileText => {
    const glyph = [GLYPH, LINE_GLYPH].find((size) => width >= size + GAP && height >= size + 0.25);
    return glyph === undefined ? { ...plain, kind: `none` } : { ...plain, kind: `glyph`, glyph };
};

// Where the words stand, from the tile's top.
const wordsAt = ({ kind, glyph, lines, large }: TileText, height: number): readonly [number, number] => {
    const tall = kind === `line` ? LINE : lines * (large ? LARGE_LINE : LINE) + LINE;
    const top = kind === `tall` ? (large ? LARGE_PAD + LARGE_GAP : PAD + GAP) + glyph : kind === `stacked` ? LOW_PAD : (height - tall) / 2;
    return [top, top + tall];
};

// All of it may be moved this near the tile's edge, and lowered by this much before it looks to have slipped.
const EDGE = 0.25;
const LOWERED = 1.25;

// A layout with its words off the fill's edge, moved up or down where the tile has the room; undefined where it has not.
const clearOf = (text: TileText, { height, surface }: TileRoom): TileText | undefined => {
    const [top, bottom] = wordsAt(text, height);
    if (surface === undefined || bottom <= surface.from || top >= surface.to) {
        return text;
    }
    const up = bottom - surface.from;
    const down = surface.to - top;
    const canRise = up <= (text.kind === `tall` ? (text.large ? LARGE_PAD : PAD) : top) - EDGE;
    const canSink = down <= Math.min(LOWERED, height - EDGE - bottom);
    if (canRise && (!canSink || up <= down)) {
        return { ...text, shift: -up };
    }
    return canSink ? { ...text, shift: down } : undefined;
};

// The first layout that fits, unless one with a glyph further down keeps its words clear of an edge that would run
// through them; where none does they are drawn in both inks (DiskMap.vue).
export const tileText = (room: TileRoom): TileText => {
    const fits = [over(room, true), over(room, false), beside(room), stacked(room), inLine(room)].filter((text) => text !== undefined);
    for (const text of fits.filter(({ glyph }, index) => index === 0 || glyph > 0)) {
        const clear = clearOf(text, room);
        if (clear !== undefined) {
            return clear;
        }
    }
    return fits[0] ?? alone(room);
};
