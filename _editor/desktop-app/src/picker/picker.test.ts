import {
    alsoChosen,
    chosenOf,
    joinPath,
    keyAction,
    moveFrom,
    nameOf,
    placeOf,
    selectable,
    typedTo,
    type KeyAction,
    type KeyPress,
    type PickerEntry,
    type PickerListing,
    type PickerPlace,
    type Want,
} from "./picker";

// The app's own file picker in the reader's words: what each row is, what the main button answers with, and what every
// key does on the list, for a folder pick and a file pick.

const folder = (name: string): PickerEntry => ({ name, kind: `folder`, size: null, modified: 1, link: false, broken: false });
const file = (name: string, size = 10): PickerEntry => ({ name, kind: `file`, size, modified: 1, link: false, broken: false });
const ENTRIES = [folder(`code`), folder(`Documents`), file(`notes.md`), file(`photo.jpg`)];
const LISTING: PickerListing = { path: `/home/ada`, parent: `/home`, entries: ENTRIES, hidden: 0, truncated: false };
const key = (name: string, mods: Partial<KeyPress> = {}): KeyPress => ({ key: name, ctrlKey: false, altKey: false, metaKey: false, ...mods });

it(`lets a folder pick go into folders only, and a file pick choose files too`, () => {
    expect(ENTRIES.map((entry) => selectable(entry, `folder`))).toEqual([true, true, false, false]);
    expect(ENTRIES.map((entry) => selectable(entry, `file`))).toEqual([true, true, true, true]);
    const broken: PickerEntry = { ...file(`gone`), kind: `other`, link: true, broken: true };
    expect(selectable(broken, `file`)).toBe(false);
});

it(`answers a folder pick with the folder selected, else the one shown; a file pick only with a file`, () => {
    expect(chosenOf(`folder`, LISTING, undefined)).toBe(`/home/ada`);
    expect(chosenOf(`folder`, LISTING, ENTRIES[0])).toBe(`/home/ada/code`);
    expect(chosenOf(`file`, LISTING, undefined)).toBeUndefined();
    expect(chosenOf(`file`, LISTING, ENTRIES[0])).toBeUndefined();
    expect(chosenOf(`file`, LISTING, ENTRIES[2])).toBe(`/home/ada/notes.md`);
    expect(chosenOf(`folder`, { ...LISTING, path: `/` }, folder(`etc`))).toBe(`/etc`);
    expect(chosenOf(`folder`, undefined, undefined)).toBeUndefined();
});

it(`moves over the rows that can be chosen, and lands on the ends`, () => {
    expect(moveFrom(ENTRIES, `folder`, -1, 1)).toBe(0);
    expect(moveFrom(ENTRIES, `folder`, 0, 1)).toBe(1);
    // A folder pick's files are passed over: the last folder is as far as it goes.
    expect(moveFrom(ENTRIES, `folder`, 1, 1)).toBe(1);
    expect(moveFrom(ENTRIES, `file`, 1, 1)).toBe(2);
    expect(moveFrom(ENTRIES, `file`, 3, 10)).toBe(3);
    expect(moveFrom(ENTRIES, `file`, 3, -10)).toBe(0);
    expect(moveFrom(ENTRIES, `file`, -1, -1)).toBe(3);
    expect(moveFrom([file(`a`)], `folder`, -1, 1)).toBe(-1);
});

it(`jumps to the name typed, and to the next one when the same letter is typed again`, () => {
    const entries = [folder(`docs`), folder(`Downloads`), folder(`music`), file(`data.csv`)];
    expect(typedTo(entries, `folder`, `d`, -1)).toBe(1);
    expect(typedTo(entries, `folder`, `d`, 1)).toBe(0);
    expect(typedTo(entries, `folder`, `do`, 0)).toBe(0);
    expect(typedTo(entries, `folder`, `dow`, 0)).toBe(1);
    expect(typedTo(entries, `file`, `da`, 0)).toBe(3);
    // A folder pick cannot land on a file.
    expect(typedTo(entries, `folder`, `da`, 0)).toBe(-1);
    expect(typedTo(entries, `folder`, `z`, 0)).toBe(-1);
});

// Enter goes into the row selected; with none selected, or with Ctrl, it is the main button.
it.each<[KeyPress, Want, number, KeyAction]>([
    [key(`ArrowDown`), `file`, -1, { kind: `move`, to: 0 }],
    [key(`ArrowUp`), `file`, 2, { kind: `move`, to: 1 }],
    [key(`End`), `folder`, 0, { kind: `move`, to: 1 }],
    [key(`Home`), `file`, 3, { kind: `move`, to: 0 }],
    [key(`PageDown`), `file`, 0, { kind: `move`, to: 3 }],
    [key(`Enter`), `folder`, 0, { kind: `open` }],
    [key(`Enter`), `folder`, -1, { kind: `choose` }],
    [key(`Enter`, { ctrlKey: true }), `folder`, 0, { kind: `choose` }],
    [key(`Backspace`), `folder`, 0, { kind: `up` }],
    [key(`ArrowUp`, { altKey: true }), `folder`, 0, { kind: `up` }],
    [key(`ArrowDown`, { altKey: true }), `folder`, 0, { kind: `open` }],
    [key(`Escape`), `folder`, 0, { kind: `cancel` }],
    [key(`l`, { ctrlKey: true }), `folder`, 0, { kind: `path`, typed: `` }],
    [key(`~`), `folder`, 0, { kind: `path`, typed: `~` }],
    [key(`h`, { ctrlKey: true }), `folder`, 0, { kind: `hidden` }],
    [key(`d`), `folder`, 0, { kind: `type`, letter: `d` }],
    [key(`Tab`), `folder`, 0, { kind: `none` }],
])(`gives the list a file manager's keys: %j`, (press, want, at, action) => {
    expect(keyAction(press, ENTRIES, want, at)).toEqual(action);
});

it(`lights the deepest one the folder shown is in`, () => {
    const places: PickerPlace[] = [
        { kind: `home`, name: ``, path: `/home/ada` },
        { kind: `drive`, name: `STICK`, path: `/run/media/ada/STICK` },
        { kind: `computer`, name: ``, path: `/` },
    ];
    expect(placeOf(places, `/home/ada/code`)?.kind).toBe(`home`);
    expect(placeOf(places, `/home/ada`)?.kind).toBe(`home`);
    expect(placeOf(places, `/home/adam`)?.kind).toBe(`computer`);
    expect(placeOf(places, `/run/media/ada/STICK/photos`)?.kind).toBe(`drive`);
    expect(placeOf(places, `/etc`)?.kind).toBe(`computer`);
});

it(`joins and splits paths as Linux writes them`, () => {
    expect(joinPath(`/home/ada`, `code`)).toBe(`/home/ada/code`);
    expect(joinPath(`/`, `etc`)).toBe(`/etc`);
    expect(nameOf(`/home/ada/code`)).toBe(`code`);
    expect(nameOf(`/home/ada/code/`)).toBe(`code`);
    expect(nameOf(`/`)).toBe(`/`);
});

it(`adds a file, takes one back and chooses up to one in a pick of many, and never a folder`, () => {
    const rows = [folder(`a`), file(`b`), file(`c`), file(`d`)];
    const two = alsoChosen(rows, new Set(), 1, 3, false);
    expect([...two]).toEqual([1, 3]);
    expect([...alsoChosen(rows, two, 3, 1, false)]).toEqual([3]);
    expect([...alsoChosen(rows, new Set(), 0, 2, true)]).toEqual([1, 2]);
    expect([...alsoChosen(rows, new Set(), -1, 2, true)]).toEqual([2]);
});
