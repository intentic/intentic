import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { homeGroups, homeOrder, labelsShown } from "./homeOrder";

const file = (name: string, mtime?: number): WorkspaceTreeEntry => ({ name, path: name, type: `file`, ...(mtime === undefined ? {} : { mtime }) });
const dir = (name: string): WorkspaceTreeEntry => ({ name, path: name, type: `dir`, children: [] });
const shape = (groups: ReturnType<typeof homeGroups>) => groups.map((group) => [group.key, group.entries.map((entry) => entry.name)]);

it(`groups by kind, folders first whatever they are called, each in natural name order with a test beside its subject`, () => {
    const groups = homeGroups([
        file(`useLayout.ts`),
        file(`b.css`),
        dir(`README.md`),
        file(`Button.vue`),
        file(`img10.png`),
        file(`Button.test.ts`),
        file(`img2.png`),
        file(`Img1.png`),
        file(`intro.mp4`),
        file(`useLayout.test.ts`),
    ]);
    expect(shape(groups)).toEqual([
        [`folders`, [`README.md`]],
        [`pictures`, [`Img1.png`, `img2.png`, `img10.png`]],
        [`media`, [`intro.mp4`]],
        [`code`, [`Button.test.ts`, `Button.vue`, `useLayout.test.ts`, `useLayout.ts`]],
        [`styles`, [`b.css`]],
    ]);
    // A folder of one kind has nothing to tell apart.
    expect([labelsShown(groups), labelsShown(homeGroups([file(`a.ts`), file(`b.ts`)]))]).toEqual([true, false]);
});

describe(`grouped by date`, () => {
    const at = (month: number, day: number, hour = 12): number => new Date(2026, month - 1, day, hour).getTime();
    const byDate = (entries: readonly WorkspaceTreeEntry[]) => homeGroups(entries, `date`, at(10, 7, 15));

    it(`keeps folders first by name, then files newest heading first, cards then pictures then chips within one`, () => {
        const groups = byDate([
            file(`old-invoice.pdf`, at(3, 2)),
            dir(`zips`),
            file(`a.zip`, at(10, 7, 10)),
            file(`b.md`, at(10, 7, 11)),
            file(`photo.png`, at(10, 7, 9)),
            file(`d.ts`, at(10, 7, 12)),
            file(`notes.md`, at(10, 6)),
            dir(`archive`),
            file(`mystery.bin`),
        ]);
        expect(shape(groups)).toEqual([
            [`folders`, [`archive`, `zips`]],
            [`today`, [`d.ts`, `b.md`, `photo.png`, `a.zip`]],
            [`yesterday`, [`notes.md`]],
            [`m-2026-03`, [`old-invoice.pdf`]],
            [`undated`, [`mystery.bin`]],
        ]);
    });

    it(`breaks a tie in time by name, so the order holds across renders`, () => {
        const same = at(10, 7, 10);
        expect(homeOrder(byDate([file(`b.txt`, same), file(`a.txt`, same)])).map((entry) => entry.name)).toEqual([`a.txt`, `b.txt`]);
    });

    it(`labels a single date heading, but not folders alone`, () => {
        expect([labelsShown(byDate([file(`a.ts`, at(10, 7))]), `date`), labelsShown(byDate([dir(`src`)]), `date`)]).toEqual([true, false]);
    });
});
