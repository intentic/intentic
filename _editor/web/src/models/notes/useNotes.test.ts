import { byUse, isNotePath, leavesSoon, noteNameOf } from "./useNotes";

const note = (title: string, conversations: number, leaves?: number) => ({
    path: `knowledge/${title}.md`,
    title,
    bytes: 1,
    conversations,
    opens: [],
    keep: false,
    ...(leaves === undefined ? {} : { leaves }),
});

it(`puts what is opened most first, and what leaves next last`, () => {
    const notes = [note(`unread, going`, 0, 3), note(`b`, 4, 20), note(`unread, new`, 0, 60), note(`kept`, 0), note(`a`, 4, 20)];
    expect(notes.toSorted(byUse).map(({ title }) => title)).toEqual([`a`, `b`, `kept`, `unread, new`, `unread, going`]);
});

it(`says a note leaves while there is still time to keep it, and never for one that stays`, () => {
    expect([note(`a`, 0, 15), note(`b`, 0, 14), note(`c`, 0, 0), note(`d`, 0)].map(leavesSoon)).toEqual([false, true, true, false]);
});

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

it(`names a note the list does not have yet by its file`, () => {
    expect(noteNameOf(`knowledge/decision/use-fly_not-aws.md`)).toBe(`Use fly not aws`);
});
