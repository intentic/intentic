// How a tile of the disk map says what it is, by the room it has (DiskMap.vue draws it, DiskTileFace.vue lays it out):
// its glyph over its name over its size; name over size where it is lower, the glyph beside the name if both fit; one
// line where it is lower still; the glyph alone; nothing, the hover still saying it all. A name that does not fit on one
// line takes a second before anything is cut, and gives up the glyph for it. Pure, so each step down is tested.

export interface TileText {
    readonly kind: `tall` | `stacked` | `line` | `glyph` | `none`;
    readonly glyph: boolean;
    readonly lines: 1 | 2;
}

/** The tile inside its seams, and its words as drawn, all in rems, so they follow the interface scale. */
export interface TileRoom {
    readonly width: number;
    readonly height: number;
    /** The name on one line, and its longest word: a word wider than the tile cannot be wrapped. */
    readonly name: number;
    readonly longestWord: number;
    readonly size: number;
}

// The face's own measures: its padding (pl-2, and pr-1, since words start at the left and only a full line meets the
// right; py-2, and py-1.5 where the tile is low), a line of either text (leading-4), the glyph (text-sm), the gap round
// it (gap-1.5), and the least of a name worth cutting short.
const SIDES = 0.75;
const PAD = 0.5;
const LOW_PAD = 0.375;
const LINE = 1;
const GLYPH = 0.875;
const GAP = 0.375;
const NAME = 2.5;

export const tileText = ({ width, height, name, longestWord, size }: TileRoom): TileText => {
    const inner = width - SIDES;
    const wrapped = name > inner && longestWord <= inner;
    const room = (lines: number): number => (lines + 1) * LINE + 2 * LOW_PAD;
    if (inner >= size && inner >= NAME && height >= room(1)) {
        const lines = wrapped && height >= room(2) ? 2 : 1;
        if (height >= (lines + 1) * LINE + 2 * PAD + GLYPH + GAP) {
            return { kind: `tall`, glyph: true, lines };
        }
        return { kind: `stacked`, glyph: lines === 1 && inner >= GLYPH + GAP + name, lines };
    }
    if (height >= LINE + 0.25 && inner >= NAME + GAP + size) {
        return { kind: `line`, glyph: inner >= GLYPH + GAP + name + GAP + size, lines: 1 };
    }
    return width >= GLYPH + PAD && height >= GLYPH + 0.25 ? { kind: `glyph`, glyph: true, lines: 1 } : { kind: `none`, glyph: false, lines: 1 };
};
