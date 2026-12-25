import { STORAGE_CLEANABILITY, type StorageCategoryUsage, type StorageScan } from "@intentic/sandbox-contract/schemas/metrics";
import { diskSegments, freeableBytes, layRegions, mapRegions, squarify } from "./diskMap";

// What the Disk card's map draws from a scan: which stretch of the bar each group takes, which categories get a tile
// of their own, how the tiles tile the box, and what the clean-up list offers. Pinned where a wrong figure would let
// the map claim more or less of the disk than the scan measured.

const usage = (over: Partial<StorageCategoryUsage> & Pick<StorageCategoryUsage, "id">): StorageCategoryUsage => ({
    cleanability: STORAGE_CLEANABILITY[over.id],
    bytes: 0,
    files: 0,
    items: [],
    ...over,
});

const scanOf = (categories: readonly StorageCategoryUsage[], disk?: StorageScan[`disk`]): StorageScan => {
    const scan: StorageScan = { startedAt: 1_790_000_000_000, finishedAt: 1_790_000_060_000, outcome: `complete`, categories: [...categories], unreadable: 0 };
    if (disk !== undefined) {
        scan.disk = disk;
    }
    return scan;
};

describe(`diskSegments`, () => {
    // Categories can span volumes and count a linked file twice: the bar never runs past its own end.
    it(`clips a count larger than the volume to the bar`, () => {
        const segments = diskSegments(scanOf([usage({ id: `workspace`, bytes: 900 }), usage({ id: `engines`, bytes: 300 })], { usedBytes: 800, totalBytes: 1000 }));
        expect(segments?.map((segment) => [segment.key, segment.start, segment.size])).toEqual([
            [`yours`, 0, 0.9],
            [`own`, 0.9, 0.09999999999999998],
        ]);
    });
});

describe(`freeableBytes`, () => {
    it(`counts what a clean would give back now, a store that names no figure as its whole size, and nothing where nothing may go`, () => {
        expect(freeableBytes(usage({ id: `docker`, bytes: 900, cleanableBytes: 200 }))).toBe(200);
        expect(freeableBytes(usage({ id: `packageStores`, bytes: 300 }))).toBe(300);
        expect(freeableBytes(usage({ id: `scratch`, bytes: 100, cleanableBytes: 0 }))).toBe(0);
        expect(freeableBytes(usage({ id: `workspace`, bytes: 9000 }))).toBe(0);
    });

    // The tile is filled by this share of itself, so a figure past its size would fill more than the tile.
    it(`never counts more than the category holds`, () => {
        expect(freeableBytes(usage({ id: `docker`, bytes: 100, cleanableBytes: 250 }))).toBe(100);
    });
});

describe(`mapRegions`, () => {
    it(`folds what is under three hundredths of the sandbox into one tile of its own group`, () => {
        const regions = mapRegions([
            usage({ id: `workspace`, bytes: 900 }),
            usage({ id: `engines`, bytes: 80 }),
            usage({ id: `state`, bytes: 5 }),
            usage({ id: `indexes`, bytes: 4 }),
            usage({ id: `logs`, bytes: 6, cleanableBytes: 2 }),
            usage({ id: `scratch`, bytes: 5, cleanableBytes: 0 }),
            usage({ id: `docker`, bytes: 0 }),
        ]);
        expect(regions.map((region) => region.tiles)).toEqual([
            [{ kind: `category`, id: `workspace`, group: `yours`, bytes: 900, freeable: 0 }],
            [
                { kind: `category`, id: `engines`, group: `own`, bytes: 80, freeable: 0 },
                { kind: `smaller`, ids: [`state`, `indexes`], group: `own`, bytes: 9, freeable: 0 },
            ],
            [{ kind: `smaller`, ids: [`logs`, `scratch`], group: `free`, bytes: 11, freeable: 2 }],
        ]);
    });
});

describe(`layRegions`, () => {
    it(`lays every tile inside its own group's patch, as big as what it holds`, () => {
        const regions = mapRegions([
            usage({ id: `workspace`, bytes: 40 }),
            usage({ id: `conversations`, bytes: 20 }),
            usage({ id: `docker`, bytes: 25 }),
            usage({ id: `engines`, bytes: 15 }),
        ]);
        const tiles = layRegions(regions, 20, 5);
        for (const tile of tiles) {
            expect(tile.w * tile.h).toBeCloseTo(tile.bytes, 6);
        }
        const right = Math.max(...tiles.filter((tile) => tile.group === `yours`).map((tile) => tile.x + tile.w));
        for (const tile of tiles.filter((other) => other.group !== `yours`)) {
            expect(tile.x).toBeGreaterThanOrEqual(right - 1e-9);
        }
    });
});

describe(`squarify`, () => {
    const area = (rect: { readonly w: number; readonly h: number }): number => rect.w * rect.h;

    it(`gives each item an area in proportion to its size, filling the box exactly`, () => {
        const items = [{ bytes: 6 }, { bytes: 6 }, { bytes: 4 }, { bytes: 3 }, { bytes: 2 }, { bytes: 2 }, { bytes: 1 }];
        const rects = squarify(items, 6, 4);
        expect(rects).toHaveLength(items.length);
        for (const rect of rects) {
            expect(area(rect)).toBeCloseTo(rect.bytes, 6);
            expect(rect.x).toBeGreaterThanOrEqual(-1e-9);
            expect(rect.y).toBeGreaterThanOrEqual(-1e-9);
            expect(rect.x + rect.w).toBeLessThanOrEqual(6 + 1e-9);
            expect(rect.y + rect.h).toBeLessThanOrEqual(4 + 1e-9);
        }
        expect(rects.reduce((total, rect) => total + area(rect), 0)).toBeCloseTo(24, 6);
    });
});
