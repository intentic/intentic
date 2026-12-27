import { editFenceOf, fenceWrites, writesSomewhere } from "./editScope";

// Pins where a member may change files by hand: the daemon's edit fence (auth/caller-fence.ts `callerEditFence`) as folders.

const at = (fence: ReturnType<typeof editFenceOf>, ...paths: string[]): boolean[] => paths.map((path) => fenceWrites(fence, path));

describe(`canWriteAt's fence`, () => {
    it(`lets a writer with edit ["docs/"] change docs/a.md and everything under docs, not src/b.ts nor the root`, () => {
        const fence = editFenceOf(`writer`, { edit: [`docs/`] });
        expect(at(fence, `docs/a.md`, `docs`, `docs/deep/x.md`, `src/b.ts`, ``, `docs2/a.md`)).toEqual([true, true, true, false, false, false]);
    });

    it(`answers nowhere for edit "none", below the writer tier, and while the answer is still on its way`, () => {
        const fences = [editFenceOf(`writer`, { edit: `none` }), editFenceOf(`collaborator`, { edit: `all` }), editFenceOf(`viewer`, undefined), editFenceOf(`writer`, undefined)];
        expect(fences.map(writesSomewhere)).toEqual([false, false, false, false]);
        expect(fences.map((fence) => fenceWrites(fence, `docs/a.md`))).toEqual([false, false, false, false]);
    });

    it(`lets a maintainer and the owner change everything, and a writer with edit "all" everything they see`, () => {
        const fences = [editFenceOf(`maintainer`, undefined), editFenceOf(`owner`, undefined), editFenceOf(`writer`, { edit: `all` })];
        expect(fences.map((fence) => at(fence, ``, `src/b.ts`))).toEqual([
            [true, true],
            [true, true],
            [true, true],
        ]);
    });

    it(`offers what an older sandbox names by area, which only it can turn into folders`, () => {
        expect(editFenceOf(`writer`, { edit: [`docs`] })).toBeUndefined();
    });
});
