import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { coverChoices, coverIn, coverIndex, coversBelow } from "./homeCover";

const entry = (path: string, extra: Partial<WorkspaceTreeEntry> = {}): WorkspaceTreeEntry => ({
    name: path.slice(path.lastIndexOf(`/`) + 1),
    path,
    type: `file`,
    ...extra,
});
const files = (...paths: string[]): WorkspaceTreeEntry[] => paths.map((path) => entry(path));

describe(`which file in a folder answers for a cover name`, () => {
    // Each listing holds its candidates worst first; the answer is always the best of them, never the first listed.
    it.each([
        [`README.md`, [`README`, `readme.txt`, `README.rst`, `README.markdown`, `readme.md`, `README.md`]],
        [`LICENSE`, [`LICENSE.txt`, `LICENSE.md`, `license`, `LICENSE`]],
        [`package.json`, [`Package.json`, `package.json`]],
    ])(`ranks what answers for %s`, (name, worstFirst) => {
        for (let count = worstFirst.length; count > 0; count -= 1) {
            expect(coverIn(files(...worstFirst.slice(0, count)), name)?.name).toBe(worstFirst[count - 1]);
        }
    });

    it.each([
        [`package.json`, files(`package.yaml`)],
        [`README.md`, files(`README.html`, `CHANGELOG.md`)],
        // Bare, but not a document: a Dockerfile.md is a note about one.
        [`Dockerfile`, files(`Dockerfile.md`)],
        [`README.md`, [entry(`README.md`, { type: `dir` })]],
        [`README.md`, [entry(`README.md`, { link: { to: `../gone.md`, state: `broken` } })]],
    ])(`finds nothing for %s in %j`, (name, listing) => {
        expect(coverIn(listing, name)).toBeUndefined();
    });
});

it(`offers the names that recur, a document's notations as one, without archives, empty files or a second spelling in one folder`, () => {
    const listed = [
        ...files(`README.md`, `web/README.md`, `api/readme.rst`, `docs/README`, `web/package.json`, `api/package.json`),
        ...files(`api/Dockerfile`, `b/site.zip`, `c/site.zip`, `d/NOTES.md`, `d/notes.txt`),
        entry(`e/.gitkeep`, { size: 0 }),
        entry(`f/.gitkeep`, { size: 0 }),
    ];
    const both = [
        { name: `README.md`, folders: 4 },
        { name: `package.json`, folders: 2 },
    ];
    expect([coverChoices(listed, 8), coverChoices(listed, 1)]).toEqual([both, both.slice(0, 1)]);
});

describe(`where the loaded tree knows of covers`, () => {
    const loaded = files(`README.md`, `packages/web/README.md`, `packages/api/readme.md`, `packages/api/src/deep/README.md`, `packages/cli/index.ts`, `packages/apiary/README.md`);
    const index = coverIndex(loaded, `README.md`);

    it(`counts the ones strictly below each folder, and lists them nearest first`, () => {
        expect([``, `packages`, `packages/api`, `packages/web`].map((dir) => index.below.get(dir))).toEqual([4, 4, 1, undefined]);
        expect(coversBelow(index, `packages`, 6)).toEqual([`packages/api`, `packages/apiary`, `packages/web`, `packages/api/src/deep`]);
        // Never a sibling that only shares its prefix.
        expect(coversBelow(index, `packages/api`, 6)).toEqual([`packages/api/src/deep`]);
        expect(coversBelow(index, ``, 1)).toEqual([`packages/api`]);
    });

    it(`counts nothing in a folder the reader cannot reach`, () => {
        const kept = coverIndex(loaded, `README.md`, (folder) => !folder.startsWith(`packages/api`));
        expect([[...kept.held].toSorted(), kept.below.get(`packages`), kept.below.get(`packages/api`)]).toEqual([[``, `packages/web`], 1, undefined]);
    });
});
