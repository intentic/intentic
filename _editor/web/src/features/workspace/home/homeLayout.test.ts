import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { bandOfIndex, homeLayout, rowIndexOf } from "./homeLayout";
import type { HomeGroup } from "./homeOrder";

const entriesOf = (prefix: string, count: number, extension: string, type: `file` | `dir` = `file`): WorkspaceTreeEntry[] =>
    Array.from({ length: count }, (_, index) => ({ name: `${prefix}${index}${extension}`, path: `${prefix}${index}${extension}`, type }));

const METRICS = { columns: 3, tileHeight: 100, labelHeight: 30, chipColumns: 2, chipHeight: 40, cardColumns: 2, cardHeight: 160 };
const folders: HomeGroup = { key: `folders`, label: `Folders`, entries: entriesOf(`d`, 3, ``, `dir`) };
const today: HomeGroup = {
    key: `today`,
    label: `Today`,
    entries: [...entriesOf(`n`, 1, `.md`), ...entriesOf(`p`, 4, `.png`), ...entriesOf(`z`, 1, `.zip`)],
};

it(`lays a folder out as bands of known height, each kind on its own grid, numbered on through the groups`, () => {
    const layout = homeLayout([folders, today], true, METRICS);
    expect(layout.bands.map((band, at) => [band.kind, layout.heights[at]])).toEqual([
        [`label`, 30],
        [`chips`, 40],
        [`chips`, 40],
        [`label`, 30],
        [`cards`, 160],
        [`tiles`, 100],
        [`tiles`, 100],
        [`chips`, 40],
    ]);
    expect(layout.rows.map((row) => [row.band, row.start, row.count])).toEqual([
        [1, 0, 2],
        [2, 2, 1],
        [4, 3, 1],
        [5, 4, 3],
        [6, 7, 1],
        [7, 8, 1],
    ]);
    expect(layout.count).toBe(9);
    // Two bands under one key would have Vue reuse one row's tiles for another's.
    expect(new Set(layout.bands.map((band) => band.key)).size).toBe(layout.bands.length);
    expect(homeLayout([folders], false, METRICS).heights).toEqual([40, 40]);
    // Before the probe has measured, or in a pane narrower than a tile.
    expect(homeLayout([today], false, { ...METRICS, columns: 0 }).rows).toHaveLength(6);
});

it(`finds the row and the band of a tile, past the labels between, and none for an index outside`, () => {
    const layout = homeLayout([folders, today], true, METRICS);
    expect([-1, 0, 1, 2, 3, 6, 7, 8, 9].map((index) => rowIndexOf(layout, index))).toEqual([-1, 0, 0, 1, 2, 3, 4, 5, -1]);
    expect([0, 3, 8].map((index) => bandOfIndex(layout, index))).toEqual([1, 4, 7]);
});
