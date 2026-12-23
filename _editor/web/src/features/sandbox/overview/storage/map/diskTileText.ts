// How a tile of the disk map says what it is, by the room it has (DiskMap.vue draws it, DiskTileFace.vue lays it out):
// its glyph over its name over its size, the words a step larger on a roomy tile; the glyph beside the two where the tile
// is low; name over size alone; one line where it is lower still; the glyph alone; nothing, the hover still saying it all.
// The glyph is as large as the words leave it room to be, and the first thing to go when a name would be cut for it: a
// name takes a second line before anything of it is. Pure, so each step down is tested.

export interface TileText {
    readonly kind: `tall` | `beside` | `stacked` | `line` | `glyph` | `none`;
    /** How large the glyph is drawn, in rems; 0 where there is none. */
    readonly glyph: number;
    readonly lines: 1 | 2;
    /** The words a step larger. */
    readonly large: boolean;
    /** How far across the tile all of it reaches, in rems: past it nothing is written. */
    readonly reach: number;
    /** How far down from its place all of it is moved to keep its words clear of the liquid's surface; up is negative. */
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
    /** The stretch of its height a liquid's surface passes over (diskFluid.ts fluidBand), where it holds one. */
    readonly surface?: { readonly from: number; readonly to: number };
}

// The face's own measures: its padding with the glyph above, on a roomy tile (p-2.5) and a smaller one (p-2), and on a
// lower one (px-2, py-1.5), a line of either text (leading-4) and of the larger name (leading-5), the gaps between glyph
// and words (gap-2, and gap-1.5 on a smaller tile; gap-2.5 beside; gap-1.5 on one line), how much wider the larger name runs (text-sm over text-xs, and
// a hair for rounding), and the least of a name worth cutting short.
const LARGE_PAD = 0.625;
const SMALL_PAD = 0.5;
const LOW_PAD = 0.375;
const LINE = 1;
const LARGE_LINE = 1.25;
const LARGE = 1.19;
const LARGE_OVER = 0.5;
const OVER = 0.375;
const ASIDE = 0.625;
const GAP = 0.375;
const NAME = 2.5;

// The glyph: the least it still reads at beside words or over them, and in a line of them, the most it is drawn at, and
// the share of a tile's width it may take, so it stands in the corner rather than across the tile.
const GLYPH = 1.25;
const SMALL_GLYPH = 1.125;
const LARGEST = 4.25;
const LARGEST_ASIDE = 2.5;
const LARGEST_IN_LINE = 1.75;
const ACROSS = 0.46;
// What it stands at over the words of a narrow tile, whose share of the width would leave it a speck.
const PLAIN = 2;
// From this size up the glyph calls for the larger words.
const ROOMY = 2.5;

const none = { glyph: 0, lines: 1, large: false, reach: 0, shift: 0 } as const;

// The width a name needs set in two lines, broken where that makes the wider of them narrowest.
const twoLines = ({ name, words }: TileRoom): number => {
    const space = words.length > 1 ? Math.max(0, (name - words.reduce((total, word) => total + word, 0)) / (words.length - 1)) : 0;
    const run = (part: readonly number[]): number => part.reduce((total, word) => total + word, 0) + space * (part.length - 1);
    return Math.min(name, ...words.slice(1).map((_, index) => Math.max(run(words.slice(0, index + 1)), run(words.slice(index + 1)))));
};

const over = (room: TileRoom, large: boolean): TileText | undefined => {
    const { width, height, name, size } = room;
    const pad = large ? LARGE_PAD : SMALL_PAD;
    const inner = width - 2 * pad;
    const scale = large ? LARGE : 1;
    const whole = name * scale <= inner;
    const wrapped = twoLines(room) * scale;
    const wraps = !whole && wrapped <= inner;
    // The larger words are for a tile they fit: a name that has to be cut is cut at the smaller size.
    if (inner < Math.max(size * scale, NAME) || (large && !whole && !wraps)) {
        return undefined;
    }
    const lines = wraps ? 2 : 1;
    const glyph = Math.min(LARGEST, inner, Math.max(PLAIN, inner * ACROSS), height - 2 * pad - (large ? LARGE_OVER : OVER) - lines * (large ? LARGE_LINE : LINE) - LINE);
    const reach = pad + Math.max(glyph, size * scale, whole ? name * scale : wraps ? wrapped : inner);
    return glyph >= (large ? ROOMY : GLYPH) ? { kind: `tall`, glyph, lines, large, reach, shift: 0 } : undefined;
};

const beside = (room: TileRoom): TileText | undefined => {
    const inner = room.width - 2 * SMALL_PAD - ASIDE;
    const most = Math.min(LARGEST_ASIDE, room.height - 2 * LOW_PAD);
    const left = (lines: number, words: number): number =>
        room.height >= (lines + 1) * LINE + 2 * LOW_PAD ? Math.min(most, inner - Math.max(words, room.size)) : 0;
    const one = left(1, room.name);
    const two = left(2, twoLines(room));
    // One line, unless breaking the name leaves the glyph clearly more room.
    const lines = one >= Math.min(two, most * 0.8) ? 1 : 2;
    const glyph = lines === 1 ? one : two;
    const words = Math.max(room.size, lines === 1 ? room.name : twoLines(room));
    return glyph >= GLYPH ? { kind: `beside`, glyph, lines, large: false, reach: SMALL_PAD + glyph + ASIDE + words, shift: 0 } : undefined;
};

const stacked = (room: TileRoom): TileText | undefined => {
    const inner = room.width - 2 * SMALL_PAD;
    const lines = room.name > inner && twoLines(room) <= inner && room.height >= 3 * LINE + 2 * LOW_PAD ? 2 : 1;
    return inner >= room.size && inner >= NAME && room.height >= (lines + 1) * LINE + 2 * LOW_PAD ? { ...none, kind: `stacked`, lines, reach: room.width } : undefined;
};

const inLine = ({ width, height, name, size }: TileRoom): TileText | undefined => {
    const inner = width - 2 * SMALL_PAD;
    if (height < LINE + 0.25 || inner < NAME + GAP + size) {
        return undefined;
    }
    const glyph = Math.min(LARGEST_IN_LINE, height - 2 * GAP, inner - 2 * GAP - name - size);
    return { ...none, kind: `line`, reach: width, glyph: glyph >= SMALL_GLYPH ? glyph : 0 };
};

const alone = ({ width, height }: TileRoom): TileText => {
    const glyph = Math.min(LARGEST_ASIDE, width - 0.375, height - 0.25);
    return glyph >= SMALL_GLYPH ? { ...none, kind: `glyph`, glyph, reach: width } : { ...none, kind: `none` };
};

// Where the words stand, from the tile's top.
const wordsAt = ({ kind, glyph, lines, large }: TileText, height: number): readonly [number, number] => {
    const tall = kind === `line` ? LINE : lines * (large ? LARGE_LINE : LINE) + LINE;
    const top = kind === `tall` ? (large ? LARGE_PAD + LARGE_OVER : SMALL_PAD + OVER) + glyph : kind === `stacked` ? LOW_PAD : (height - tall) / 2;
    return [top, top + tall];
};

// Words may come this near the tile's edge to clear a surface, a glyph over them may shrink to this, and it may be
// lowered by this much before it looks to have slipped from its corner.
const EDGE = 0.25;
const SHRUNK = 1.5;
const LOWERED = 1.25;

// Words a surface would run through are moved off it where the tile has the room: over it, a glyph standing on them
// giving up some of its size, or under it. Where neither has room they stay, drawn in both inks (DiskTileFace.vue).
const clearOf = (text: TileText, { height, surface }: TileRoom): TileText => {
    if (surface === undefined || text.kind === `glyph` || text.kind === `none`) {
        return text;
    }
    const [top, bottom] = wordsAt(text, height);
    if (bottom <= surface.from || top >= surface.to) {
        return text;
    }
    const up = bottom - surface.from;
    const down = surface.to - top;
    const standsOn = text.kind === `tall`;
    const canRise = up <= (standsOn ? text.glyph - SHRUNK : top - EDGE);
    const canSink = down <= Math.min(height - EDGE - bottom, standsOn ? LOWERED : Number.POSITIVE_INFINITY);
    if (canSink && (!canRise || down < up)) {
        return { ...text, shift: down };
    }
    return canRise ? (standsOn ? { ...text, glyph: text.glyph - up } : { ...text, shift: -up }) : text;
};

export const tileText = (room: TileRoom): TileText =>
    clearOf(over(room, true) ?? over(room, false) ?? beside(room) ?? stacked(room) ?? inLine(room) ?? alone(room), room);
