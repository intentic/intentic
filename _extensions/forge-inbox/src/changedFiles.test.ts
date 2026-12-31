import { changeOf, filesPageOf, folderOf, nameOf, shownChangesOf } from "./changedFiles";
import { aPull } from "./item.testing";

// What a pull request changes, as the app's own viewer takes it.

const lines = { additions: 3, deletions: 1 };
const diff = { files: 2, additions: 6, deletions: 2, changed: [{ path: `src/a.ts`, ...lines, status: `modified` }, { path: `b.ts`, ...lines, status: `renamed`, was: `old.ts` }] };
const words = { sourceLabel: `Open on GitHub`, read: (path: string) => Promise.resolve({ after: path }) };

test(`the forges' words for a file are git's, one neither knows a plain change`, () => {
    const statuses = [`added`, `copied`, `removed`, `renamed`, `modified`, `changed`, undefined];
    expect(statuses.map((status) => changeOf({ path: `a`, ...lines, status }).status)).toEqual([`added`, `added`, `deleted`, `renamed`, `modified`, `modified`, `modified`]);
    expect(changeOf({ path: `b.ts`, ...lines, status: `renamed`, was: `old.ts` })).toEqual({ path: `b.ts`, status: `renamed`, from: `old.ts`, ...lines });
    expect([nameOf(`src/x/a.ts`), folderOf(`src/x/a.ts`), nameOf(`a.ts`), folderOf(`a.ts`)]).toEqual([`a.ts`, `src/x`, `a.ts`, ``]);
});

test(`a change opens on the file pressed, known by the commits it runs between, and reads each file by its path`, async () => {
    const shown = shownChangesOf(aPull(), { ...diff, from: `f04c000`, to: `4ead000` }, `b.ts`, words);
    expect(shown).toMatchObject({
        key: `forge:intentic:pull:71:f04c000:4ead000`,
        scope: `intentic`,
        title: `#71 chore(tools): bump the tool versions`,
        open: `b.ts`,
        source: { label: `Open on GitHub`, url: `https://github.com/intentic/intentic/pull/71/files` },
    });
    expect(shown?.files.map((file) => file.path)).toEqual([`src/a.ts`, `b.ts`]);
    expect(await shown?.read({ path: `src/a.ts`, status: `modified` })).toEqual({ after: `src/a.ts` });
});

test(`without the commits no file can be read here, and each forge has its own page of the files`, () => {
    expect(shownChangesOf(aPull(), diff, `b.ts`, words)).toBeUndefined();
    expect(filesPageOf({ host: `gitlab`, url: `https://gitlab.com/a/b/-/merge_requests/9` })).toBe(`https://gitlab.com/a/b/-/merge_requests/9/diffs`);
});
