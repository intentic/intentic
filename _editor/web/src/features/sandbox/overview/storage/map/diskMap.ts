import type { StorageCategoryId, StorageCategoryUsage, StorageScan } from "@intentic/sandbox-contract/schemas/metrics";
import { cleanOffer, uncountedBytes } from "../storageView";

// How the Disk card draws a scan as a map (2026-11-24): the whole volume as one bar, the sandbox's own share of it
// opened into a treemap whose tiles are as big as what they hold, each kind of space a region of its own colour.
// Pure, so the card and its tests read the same figures.

// The kinds of space: caches and leftovers the card may clean, the reader's own work (their files, their conversations
// and the copies those work in), and the sandbox's system, which it needs to run.
export type DiskGroup = `free` | `yours` | `own`;
export const DISK_GROUPS: readonly DiskGroup[] = [`free`, `yours`, `own`];

const YOURS: ReadonlySet<StorageCategoryId> = new Set([`workspace`, `conversations`, `checkouts`, `repositories`, `restorePoints`]);

export const groupOf = ({ id, cleanability }: Pick<StorageCategoryUsage, "id" | "cleanability">): DiskGroup =>
    cleanability !== `none` ? `free` : YOURS.has(id) ? `yours` : `own`;

// One hue per group, the same on the bar, the map, the legend and a category's page: the chart palette's own, each softened
// toward white so a map of them sits in the room rather than shouting over it. The tiles wear theirs thinned into the
// card, which keeps their words in the page's ink. The accent is none of the three: at full strength it marks what can
// go now (FREEABLE) and nothing else, which on a map of caches in the accent's own tint nobody could tell apart.
const HUE = {
    free: `color-mix(in oklab, var(--color-series-2) 68%, white)`,
    yours: `color-mix(in oklab, var(--color-series-3) 78%, white)`,
    own: `color-mix(in oklab, var(--color-series-5) 70%, white)`,
} as const satisfies Record<DiskGroup, string>;
const TILE_STRENGTH = { free: 52, yours: 56, own: 46 } as const satisfies Record<DiskGroup, number>;

export const groupSwatch = (group: DiskGroup): { readonly backgroundColor: string } => ({ backgroundColor: HUE[group] });
/** The hue itself, for what mixes its own tones from it (DiskGlyph.vue). */
export const groupHue = (group: DiskGroup): { readonly "--disk-hue": string } => ({ "--disk-hue": HUE[group] });

// A tile is lit like the app's own surfaces, from above: a shade lighter at its head than at its foot, and a lip of light
// along its top edge.
export const groupTile = (group: DiskGroup): { readonly background: string } => {
    const base = `color-mix(in oklab, ${HUE[group]} ${TILE_STRENGTH[group]}%, var(--color-card))`;
    return { background: `linear-gradient(to bottom, color-mix(in oklab, ${base} 91%, white), ${base} 50%, color-mix(in oklab, ${base} 92%, black))` };
};
export const FREEABLE = `bg-primary-fill`;

export const groupBytes = (categories: readonly StorageCategoryUsage[], group: DiskGroup): number =>
    categories.reduce((total, category) => (groupOf(category) === group ? total + category.bytes : total), 0);

// The groups that hold anything, the largest first: the order the bar, the map and the legend all read in.
export const groupsBySize = (categories: readonly StorageCategoryUsage[]): readonly DiskGroup[] =>
    DISK_GROUPS.filter((group) => groupBytes(categories, group) > 0).toSorted((a, b) => groupBytes(categories, b) - groupBytes(categories, a));

// What cleaning a category would give back now. A store whose own tool decides what goes (a package store) names no
// figure, so it counts as its whole size, a ceiling.
export const freeableBytes = (category: StorageCategoryUsage): number => {
    const offer = cleanOffer(category);
    return offer.kind === `clean` ? Math.min(category.bytes, offer.bytes ?? category.bytes) : 0;
};

// One stretch of the whole-disk bar, as fractions of the volume: each group the scan counted, then what the volume
// reports used that no category holds. The free space is the track the bar is drawn on.
export interface DiskSegment {
    readonly key: DiskGroup | `outside`;
    readonly bytes: number;
    readonly start: number;
    readonly size: number;
}

// Absent when the volume would not say how big it is. The categories can span volumes and count a file twice
// where it is linked, so the stretches are clipped to the bar rather than trusted to fit it.
export const diskSegments = (scan: StorageScan): readonly DiskSegment[] | undefined => {
    const total = scan.disk?.totalBytes ?? 0;
    if (total <= 0) {
        return undefined;
    }
    const parts: readonly (readonly [DiskSegment[`key`], number])[] = [
        ...groupsBySize(scan.categories).map((group) => [group, groupBytes(scan.categories, group)] as const),
        [`outside`, uncountedBytes(scan) ?? 0],
    ];
    const segments: DiskSegment[] = [];
    let start = 0;
    for (const [key, bytes] of parts) {
        const size = Math.min(1 - start, bytes / total);
        if (size > 0) {
            segments.push({ key, bytes, start, size });
            start += size;
        }
    }
    return segments;
};

// A tile of the map: one category, or the categories of one group too small to name, folded into one.
export type DiskTile =
    | { readonly kind: `category`; readonly id: StorageCategoryId; readonly group: DiskGroup; readonly bytes: number; readonly freeable: number }
    | { readonly kind: `smaller`; readonly ids: readonly StorageCategoryId[]; readonly group: DiskGroup; readonly bytes: number; readonly freeable: number };

export interface DiskRegion {
    readonly group: DiskGroup;
    readonly bytes: number;
    readonly tiles: readonly DiskTile[];
}

// Under this share of what the scan counted a category folds into its group's "smaller" tile. At a hundredth (until
// 2026-12-16) a card a column wide drew half its tiles as bare figures with no name, which made the map read as noise;
// at three hundredths what is left is named, and the folded ones are listed on the "smaller" tile's page.
const SMALL_SHARE = 0.03;

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

// Folded within its group (2026-12-23): one tile for the small ones of every kind had no colour of its own to wear, so it
// wore the system's and passed gigabytes of caches off as space nobody could touch.
export const mapRegions = (categories: readonly StorageCategoryUsage[]): readonly DiskRegion[] => {
    const counted = sum(categories.map((category) => category.bytes));
    return groupsBySize(categories).map((group): DiskRegion => {
        const members = categories.filter((category) => category.bytes > 0 && groupOf(category) === group).toSorted((a, b) => b.bytes - a.bytes);
        const small = members.filter((category) => category.bytes / counted < SMALL_SHARE);
        // Folding a single category saves no room and hides its name, so a tail of one keeps its own tile.
        const folds = small.length > 1;
        const tiles = members
            .filter((category) => !folds || !small.includes(category))
            .map((category): DiskTile => ({ kind: `category`, id: category.id, group, bytes: category.bytes, freeable: freeableBytes(category) }));
        const smaller: DiskTile = {
            kind: `smaller`,
            ids: small.map((category) => category.id),
            group,
            bytes: sum(small.map((category) => category.bytes)),
            freeable: sum(small.map(freeableBytes)),
        };
        return { group, bytes: groupBytes(categories, group), tiles: folds ? [...tiles, smaller] : tiles };
    });
};

export interface Rect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
}

// Rectangles whose areas are the items' sizes, filling width × height (Bruls, Huizing and van Wijk's squarified
// treemap): items, largest first, go into a row along the shorter side for as long as that keeps the row's worst
// rectangle closer to a square, and each finished row takes its strip off the room left.
export const squarify = <T extends { readonly bytes: number }>(items: readonly T[], width: number, height: number): readonly (T & Rect)[] => {
    const total = sum(items.map((item) => Math.max(0, item.bytes)));
    if (total <= 0 || width <= 0 || height <= 0) {
        return [];
    }
    const scale = (width * height) / total;
    const out: (T & Rect)[] = [];
    let x = 0;
    let y = 0;
    let w = width;
    let h = height;
    // The worst aspect ratio a row would have laid along a side of this length.
    const worst = (row: readonly { readonly area: number }[], side: number): number => {
        const area = row.reduce((acc, cell) => acc + cell.area, 0);
        const largest = Math.max(...row.map((cell) => cell.area));
        const smallest = Math.min(...row.map((cell) => cell.area));
        return Math.max((side * side * largest) / (area * area), (area * area) / (side * side * smallest));
    };
    const lay = (row: readonly { readonly item: T; readonly area: number }[]): void => {
        const area = row.reduce((acc, cell) => acc + cell.area, 0);
        if (w >= h) {
            // A column down the left of the room left.
            const columnWidth = area / h;
            let top = y;
            for (const cell of row) {
                const cellHeight = cell.area / columnWidth;
                out.push({ ...cell.item, x, y: top, w: columnWidth, h: cellHeight });
                top += cellHeight;
            }
            x += columnWidth;
            w -= columnWidth;
        } else {
            // A row across the top of the room left.
            const rowHeight = area / w;
            let left = x;
            for (const cell of row) {
                const cellWidth = cell.area / rowHeight;
                out.push({ ...cell.item, x: left, y, w: cellWidth, h: rowHeight });
                left += cellWidth;
            }
            y += rowHeight;
            h -= rowHeight;
        }
    };
    let row: { readonly item: T; readonly area: number }[] = [];
    for (const item of items) {
        const cell = { item, area: Math.max(0, item.bytes) * scale };
        if (row.length > 0 && worst([...row, cell], Math.min(w, h)) > worst(row, Math.min(w, h))) {
            lay(row);
            row = [];
        }
        row.push(cell);
    }
    if (row.length > 0) {
        lay(row);
    }
    return out;
};

// The map laid out: each group a region as big as what it holds, its tiles laid inside it, so one kind of space is one
// patch of colour rather than tiles scattered by size.
export const layRegions = (regions: readonly DiskRegion[], width: number, height: number): readonly (DiskTile & Rect)[] =>
    squarify(regions, width, height).flatMap((region) =>
        squarify(region.tiles, region.w, region.h).map((tile) => ({ ...tile, x: region.x + tile.x, y: region.y + tile.y })),
    );

// What can be cleaned now, one line each in the clean-up list, the most it would give back first.
export interface CleanChoice {
    readonly id: StorageCategoryId;
    readonly bytes: number;
    // The figure is what cleaning frees, not the most it could.
    readonly exact: boolean;
    // Cleaning it costs something that does not come back; the list leaves it unticked until the reader ticks it.
    readonly confirm: boolean;
}

export const cleanChoices = (categories: readonly StorageCategoryUsage[]): readonly CleanChoice[] =>
    categories
        .flatMap((category): CleanChoice[] => {
            const offer = cleanOffer(category);
            return offer.kind === `clean`
                ? [{ id: category.id, bytes: freeableBytes(category), exact: offer.bytes !== undefined, confirm: offer.confirm }]
                : [];
        })
        .toSorted((a, b) => b.bytes - a.bytes);

export const choiceBytes = (choices: readonly CleanChoice[]): number => choices.reduce((total, choice) => total + choice.bytes, 0);
