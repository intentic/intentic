import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { aspectFor, edgeNeeded, justifyRows, readsAsGallery, sharedStart, tooSmallFor, typicalAspect } from "./homeGallery";

const METRICS = { width: 1000, targetHeight: 200, gap: 8 };
const rowWidth = (widths: readonly number[]): number => widths.reduce((sum, width) => sum + width, 0) + METRICS.gap * (widths.length - 1);

const files = (...names: string[]): WorkspaceTreeEntry[] => names.map((name) => ({ name, path: `shots/${name}`, type: `file` }));

describe(`justified rows`, () => {
    it(`fill the pane exactly near the target height, keep each picture's shape, and lose none`, () => {
        const aspects = Array.from({ length: 60 }, (_, at) => [1.5, 0.67, 1, 1.78, 2.2, 0.56][at % 6]!);
        const rows = justifyRows(aspects, METRICS);
        let next = 0;
        for (const row of rows) {
            expect(row.start).toBe(next);
            next += row.widths.length;
            expect(row.height).toBeGreaterThan(200 * 0.65);
            expect(row.height).toBeLessThan(200 * 1.5);
            // The last picture of a justified row takes the rounding, so it is the one allowed a few pixels.
            row.widths.slice(0, -1).forEach((width, at) => expect(Math.abs(width / row.height - aspects[row.start + at]!)).toBeLessThan(0.02));
        }
        expect(next).toBe(60);
        expect(new Set(rows.slice(0, -1).map((row) => rowWidth(row.widths)))).toEqual(new Set([1000]));
    });

    it(`leave the last row at the target height rather than blowing two pictures up to fill it`, () => {
        const last = justifyRows([1.5, 1.5, 1.5, 1.5, 1, 1], METRICS).at(-1)!;
        expect(last.height).toBe(200);
        expect(rowWidth(last.widths)).toBeLessThan(1000);
    });

    it(`give a picture wider than the pane a row of its own, and hold extreme or unknown shapes to ones a row can carry`, () => {
        const [first] = justifyRows([2.5, 1], { ...METRICS, width: 300 });
        expect(first!.widths).toHaveLength(1);
        expect(first!.widths[0]).toBeLessThanOrEqual(300);
        const drawn = [1440 / 9000, 8, Number.NaN, 0].map((aspect) => justifyRows([aspect], { ...METRICS, width: 10_000 })[0]!.widths[0]);
        expect(drawn).toEqual([100, 500, 200, 200]);
        expect(justifyRows([], METRICS)).toEqual([]);
    });
});

it.each([
    [[`a.png`, `b.jpg`, `c.webp`, `notes.md`], true],
    [[`9x16.mp4`, `16x9.mp4`], true],
    [[`a.png`, `b.png`, `notes.md`, `list.csv`], false],
    [[`shot.png`], false],
])(`reads a folder of %j as a gallery: %p`, (names, gallery) => {
    const folders: WorkspaceTreeEntry[] = [`2024`, `2025`, `raw`].map((name) => ({ name, path: `shots/${name}`, type: `dir` }));
    // The folders beside them are drawn above a gallery and never counted.
    expect([readsAsGallery(files(...names)), readsAsGallery([...folders, ...files(...names)])]).toEqual([gallery, gallery]);
});

it(`guesses a picture's proportions from the folder's median until it is measured`, () => {
    const [picture, video, other] = files(`a.png`, `a.mp4`, `notes.md`);
    expect([typicalAspect([]), typicalAspect([1, 3, 2]), typicalAspect([1, 2])]).toEqual([undefined, 2, 1.5]);
    expect([aspectFor(picture!, 0.5, 1.5), aspectFor(picture!, undefined, 1.5), aspectFor(video!, undefined, undefined), aspectFor(other!, undefined, 1.5)]).toEqual([
        0.5,
        1.5,
        16 / 9,
        1,
    ]);
});

it.each([
    [[`intentic-day100-16x9.mp4`, `intentic-day100-9x16.mp4`, `intentic-drifted-9x16.mp4`], `intentic-`],
    [[`IMG_0001.jpg`, `IMG_0002.jpg`], `IMG_`],
    // A time keeps its dots: the cut falls at the word before it.
    [[`Screenshot 2026-10-19 at 14.03.12.png`, `Screenshot 2026-10-19 at 14.05.01.png`], `Screenshot 2026-10-19 at `],
    [[`photo1.jpg`, `photo2.jpg`], ``],
    [[`a-1.png`, `a-2.png`], ``],
    // Giving it up would leave the first with no name.
    [[`clip-.mp4`, `clip-a.mp4`], ``],
    [[`intentic-day100.mp4`], ``],
])(`finds the start %j share`, (names, shared) => {
    expect(sharedStart(names)).toBe(shared);
});

it(`asks for the pixels a covering picture is drawn at, never past its own, and leaves an icon at its own size`, () => {
    // A 16:9 shot in a 320×180 box on a 2× screen; a portrait cropped into a square box is drawn taller than it.
    expect([edgeNeeded(320, 180, 16 / 9, 2), edgeNeeded(200, 200, 0.5, 1), edgeNeeded(800, 450, 16 / 9, 2, 1000)]).toEqual([640, 400, 1000]);
    expect([tooSmallFor({ width: 64, height: 64 }, 200, 200), tooSmallFor({ width: 120, height: 90 }, 240, 180)]).toEqual([true, false]);
});
