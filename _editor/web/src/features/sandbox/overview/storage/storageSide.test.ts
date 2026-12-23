import { mapRegions } from "./map/diskMap";
import { pageKeyOf, smallerGroup, StorageSideInputSchema, storageSideInput } from "./storageSide";

// Which page a tile of the map opens: a category's own, or the list of one group's small ones. Each group folds its own,
// so two "smaller" tiles on one map must never share a page.

const usage = (id: `workspace` | `logs` | `scratch` | `state` | `indexes`, bytes: number) => ({ id, bytes, cleanability: `none` as const, files: 0, items: [] });

describe(`pageKeyOf`, () => {
    it(`opens a category's own page, and a page per group for its small ones`, () => {
        const regions = mapRegions([
            usage(`workspace`, 900),
            { ...usage(`logs`, 6), cleanability: `safe` },
            { ...usage(`scratch`, 5), cleanability: `safe` },
            usage(`state`, 4),
            usage(`indexes`, 3),
        ]);
        const keys = regions.flatMap((region) => region.tiles.map(pageKeyOf));
        expect(keys).toEqual([`workspace`, `smaller:free`, `smaller:own`]);
        expect(keys.map(smallerGroup)).toEqual([undefined, `free`, `own`]);
        for (const key of keys) {
            expect(StorageSideInputSchema.parse(storageSideInput(key))).toEqual({ category: key });
        }
    });
});
