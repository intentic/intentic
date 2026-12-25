import { isNotePath } from "./useNotes";

it(`knows a note by its folder, and nothing else of the folder's`, () => {
    const folders = [{ folder: `knowledge` }];
    expect([`knowledge/a.md`, `knowledge/decision/b.MD`, `knowledge/a.png`, `knowledge-old/a.md`, `README.md`].map((path) => isNotePath(folders, path))).toEqual([
        true,
        true,
        false,
        false,
        false,
    ]);
});
