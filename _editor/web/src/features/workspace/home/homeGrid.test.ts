import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { type GridKey, moveInGrid } from "./homeGrid";
import { type HomeGallery, homeLayout } from "./homeLayout";
import type { HomeGroup, HomeGroupKey } from "./homeOrder";

const entriesOf = (prefix: string, count: number, extension = `.png`, type: `file` | `dir` = `file`): WorkspaceTreeEntry[] =>
    Array.from({ length: count }, (_, index) => ({ name: `${prefix}${index}${extension}`, path: `${prefix}${index}${extension}`, type }));

const METRICS = { columns: 3, tileHeight: 100, labelHeight: 30, chipColumns: 2, chipHeight: 40, cardColumns: 2, cardHeight: 160 };
const group = (key: HomeGroupKey, entries: WorkspaceTreeEntry[]): HomeGroup => ({ key, label: key, entries });
// The moves of `table` that landed somewhere else, with where they did.
const strays = (layout: ReturnType<typeof homeLayout>, table: readonly (readonly [from: number, key: GridKey, to: number])[]) =>
    table.flatMap(([from, key, to]) => {
        const landed = moveInGrid(layout, from, key);
        return landed === to ? [] : [{ from, key, to, landed }];
    });

it(`travels tiles by row, across a group boundary, and holds at the edges`, () => {
    // Four tiles in three columns, [0 1 2] / [3], then a second group of two, [4 5].
    expect(
        strays(homeLayout([group(`pictures`, entriesOf(`p`, 4)), group(`media`, entriesOf(`m`, 2, `.mp4`))], true, METRICS), [
            [0, `ArrowRight`, 1],
            [3, `ArrowRight`, 4],
            [4, `ArrowLeft`, 3],
            [0, `ArrowLeft`, 0],
            [5, `ArrowRight`, 5],
            [0, `ArrowDown`, 3],
            [3, `ArrowUp`, 0],
            // Nothing under column 2 in the shorter row: its last tile.
            [2, `ArrowDown`, 3],
            [3, `ArrowDown`, 4],
            [1, `ArrowUp`, 1],
            [5, `ArrowDown`, 5],
            [-1, `ArrowDown`, 0],
            [-1, `End`, 5],
            [2, `Home`, 0],
        ]),
    ).toEqual([]);
    expect(strays(homeLayout([], true, METRICS), [[0, `ArrowRight`, -1]])).toEqual([]);
});

it(`crosses between folder chips and tiles by where each stands across the pane`, () => {
    // Two chips to a row, [0 1] / [2], over a row of three tiles, [3 4 5].
    expect(
        strays(homeLayout([group(`folders`, entriesOf(`d`, 3, ``, `dir`)), group(`pictures`, entriesOf(`p`, 3))], true, METRICS), [
            [1, `ArrowDown`, 2],
            [2, `ArrowDown`, 3],
            [5, `ArrowUp`, 2],
        ]),
    ).toEqual([]);
});

describe(`over a gallery`, () => {
    const gallery = (aspects: readonly number[]): HomeGallery => ({
        width: 1000,
        targetHeight: 200,
        gap: 8,
        captionHeight: 24,
        rowGap: 12,
        aspectOf: (entry) => aspects[Number.parseInt(entry.name.slice(1), 10)]!,
    });

    it(`moves Down from a chip onto the picture nearest under it, not the first one`, () => {
        // Two chips across 1000px over three 200px squares: the left one's middle (250) is over the second picture, the
        // right one's (750) past the third.
        expect(
            strays(
                homeLayout(
                    [group(`folders`, entriesOf(`d`, 2, ``, `dir`)), group(`pictures`, entriesOf(`p`, 3))],
                    false,
                    METRICS,
                    gallery([1, 1, 1]),
                ),
                [
                    [0, `ArrowDown`, 3],
                    [1, `ArrowDown`, 4],
                    [4, `ArrowUp`, 1],
                ],
            ),
        ).toEqual([]);
    });

    it(`lands on the picture standing under the one left, even where a narrower one's middle is nearer`, () => {
        const layout = homeLayout([group(`pictures`, entriesOf(`p`, 5))], false, METRICS, gallery([2, 2.5, 0.5, 2.5, 2.5]));
        const [top, bottom] = layout.rows;
        const from = top!.start + 1;
        const [left, right] = top!.spans![1]!;
        const [under, over] = bottom!.spans![moveInGrid(layout, from, `ArrowDown`) - bottom!.start]!;
        expect(under).toBeLessThanOrEqual((left + right) / 2);
        expect(over).toBeGreaterThanOrEqual((left + right) / 2);
    });
});
