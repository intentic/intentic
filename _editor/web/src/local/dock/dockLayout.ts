// WHERE EACH THING IN THE DOCK STANDS, and how large it is: in the screen's own pixels, whatever size the reader's text is,
// since the strip the dock stands on is that high. Things stand in groups, one to a resource, a rule between two of them.
// Near the pointer they are larger, as in every dock of this kind, and the dock is wider by that much: it is moved so that
// what is under the pointer stays there. Pure.

/** The least room between two things, and at either end; and what a rule takes up between two groups. */
export const GAP = 6;
export const PAD = 9;
export const RULE = 17;

export const TILE = 48;
const LEAST = 24;
/** What is kept free of it at each side of the screen, for as far as the largest of it moves out. */
const MARGIN = 40;

/** How large the thing under the pointer is, and how far from the pointer nothing is larger any more, in things. */
const LARGEST = 1.34;
const NEAR = 2.4;

const sum = (all: readonly number[]): number => all.reduce((total, one) => total + one, 0);

/** What is not a thing: the ends, the gaps in each of `groups`, given by how many are in it, and the rules between them. */
const between = (groups: readonly number[]): number =>
    2 * PAD + sum(groups.map((count) => Math.max(count - 1, 0) * GAP)) + Math.max(groups.length - 1, 0) * RULE;

/** How large a thing is where nothing points at it: as large as they can all be on a screen this wide. */
export const tileSize = (groups: readonly number[], screen: number): number => {
    const room = screen - 2 * MARGIN - between(groups);
    return Math.max(LEAST, Math.min(TILE, Math.floor(room / Math.max(sum(groups), 1))));
};

export const dockWidth = (groups: readonly number[], size: number): number => between(groups) + sum(groups) * size;

/** The left edge of each thing, from the dock's own. */
export const edgesOf = (groups: readonly number[], size: number): number[][] => {
    let at = PAD;
    return groups.map((count, group) => {
        at += group === 0 ? 0 : RULE;
        const edges = Array.from({ length: count }, (_, index) => at + index * (size + GAP));
        at += count * size + Math.max(count - 1, 0) * GAP;
        return edges;
    });
};

export interface Grown {
    /** Each thing's size, group by group. */
    readonly sizes: readonly (readonly number[])[];
    /** How far the dock, which stands in the middle, is moved to the right. */
    readonly shift: number;
}

/** Everything as large as it is for a pointer `at` along the dock, from the edge it has with nothing larger. */
export const grown = (groups: readonly number[], size: number, at: number | undefined): Grown => {
    if (at === undefined) {
        return { sizes: groups.map((count) => Array.from({ length: count }, () => size)), shift: 0 };
    }
    const reach = NEAR * (size + GAP);
    let more = 0;
    let before = 0;
    const sizes = edgesOf(groups, size).map((edges) =>
        edges.map((edge) => {
            const away = Math.abs(edge + size / 2 - at);
            const extra = away >= reach ? 0 : (size * (LARGEST - 1) * (1 + Math.cos((Math.PI * away) / reach))) / 2;
            more += extra;
            before += extra * Math.min(Math.max((at - edge) / size, 0), 1);
            return size + extra;
        }),
    );
    return { sizes, shift: more / 2 - before };
};

/** Which place among `groups` something let go of `at` along the dock has: after each whose middle it is past. */
export const placeAt = (groups: readonly number[], size: number, at: number): number =>
    edgesOf(groups, size).filter((edges, group) => {
        const [first = 0] = edges;
        const count = groups[group] ?? 0;
        return at > first + (count * size + Math.max(count - 1, 0) * GAP) / 2;
    }).length;
