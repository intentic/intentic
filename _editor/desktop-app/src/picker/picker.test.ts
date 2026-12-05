import { registerDesktopCatalog } from "../i18n";
import {
    chosenOf,
    countWords,
    entryIcon,
    joinPath,
    keyAction,
    moveFrom,
    nameOf,
    placeLabel,
    placeOf,
    refusalWords,
    selectable,
    titleOf,
    typedTo,
    type KeyPress,
    type PickerEntry,
    type PickerListing,
    type PickerPlace,
} from "./picker";

// The app's own file picker in the reader's words: what each row is, what the main button answers with, and what every
// key does on the list, for a folder pick and a file pick.

await registerDesktopCatalog();

const folder = (name: string): PickerEntry => ({ name, kind: `folder`, size: null, modified: 1, link: false, broken: false });
const file = (name: string, size = 10): PickerEntry => ({ name, kind: `file`, size, modified: 1, link: false, broken: false });
const ENTRIES = [folder(`code`), folder(`Documents`), file(`notes.md`), file(`photo.jpg`)];
const LISTING: PickerListing = { path: `/home/ada`, parent: `/home`, entries: ENTRIES, hidden: 0, truncated: false };
const key = (name: string, mods: Partial<KeyPress> = {}): KeyPress => ({ key: name, ctrlKey: false, altKey: false, metaKey: false, ...mods });

it(`names the card by what it asks for, unless the caller has words of its own`, () => {
    expect(titleOf({ want: `folder`, title: null, start: null })).toBe(`Choose a folder`);
    expect(titleOf({ want: `file`, title: null, start: null })).toBe(`Choose a file`);
    expect(titleOf({ want: `folder`, title: `Choose the folder to keep in sync with work`, start: null })).toBe(
        `Choose the folder to keep in sync with work`,
    );
});

it(`lets a folder pick go into folders only, and a file pick choose files too`, () => {
    expect(ENTRIES.map((entry) => selectable(entry, `folder`))).toEqual([true, true, false, false]);
    expect(ENTRIES.map((entry) => selectable(entry, `file`))).toEqual([true, true, true, true]);
    const broken: PickerEntry = { ...file(`gone`), kind: `other`, link: true, broken: true };
    expect(selectable(broken, `file`)).toBe(false);
    expect(entryIcon(broken)).toBe(`link-broken`);
    expect(entryIcon(folder(`x`))).toBe(`folder`);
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

it(`gives the list the keys a file manager has`, () => {
    expect(keyAction(key(`ArrowDown`), ENTRIES, `file`, -1)).toEqual({ kind: `move`, to: 0 });
    expect(keyAction(key(`ArrowUp`), ENTRIES, `file`, 2)).toEqual({ kind: `move`, to: 1 });
    expect(keyAction(key(`End`), ENTRIES, `folder`, 0)).toEqual({ kind: `move`, to: 1 });
    expect(keyAction(key(`Home`), ENTRIES, `file`, 3)).toEqual({ kind: `move`, to: 0 });
    expect(keyAction(key(`PageDown`), ENTRIES, `file`, 0)).toEqual({ kind: `move`, to: 3 });
    // Enter goes into the row selected; with none selected, or with Ctrl, it is the main button.
    expect(keyAction(key(`Enter`), ENTRIES, `folder`, 0)).toEqual({ kind: `open` });
    expect(keyAction(key(`Enter`), ENTRIES, `folder`, -1)).toEqual({ kind: `choose` });
    expect(keyAction(key(`Enter`, { ctrlKey: true }), ENTRIES, `folder`, 0)).toEqual({ kind: `choose` });
    expect(keyAction(key(`Backspace`), ENTRIES, `folder`, 0)).toEqual({ kind: `up` });
    expect(keyAction(key(`ArrowUp`, { altKey: true }), ENTRIES, `folder`, 0)).toEqual({ kind: `up` });
    expect(keyAction(key(`ArrowDown`, { altKey: true }), ENTRIES, `folder`, 0)).toEqual({ kind: `open` });
    expect(keyAction(key(`Escape`), ENTRIES, `folder`, 0)).toEqual({ kind: `cancel` });
    expect(keyAction(key(`l`, { ctrlKey: true }), ENTRIES, `folder`, 0)).toEqual({ kind: `path`, typed: `` });
    expect(keyAction(key(`/`), ENTRIES, `folder`, 0)).toEqual({ kind: `path`, typed: `/` });
    expect(keyAction(key(`~`), ENTRIES, `folder`, 0)).toEqual({ kind: `path`, typed: `~` });
    expect(keyAction(key(`h`, { ctrlKey: true }), ENTRIES, `folder`, 0)).toEqual({ kind: `hidden` });
    expect(keyAction(key(`d`), ENTRIES, `folder`, 0)).toEqual({ kind: `type`, letter: `d` });
    expect(keyAction(key(`Tab`), ENTRIES, `folder`, 0)).toEqual({ kind: `none` });
    expect(keyAction(key(`ArrowDown`), [], `folder`, -1)).toEqual({ kind: `none` });
});

it(`says why a folder could not be shown, naming its last part`, () => {
    const refusal = (kind: Parameters<typeof refusalWords>[0][`kind`], path = `/root/secret`) => refusalWords({ kind, path, detail: `` }, `folder`);
    expect(refusal(`denied`)).toBe(`You don't have permission to open “secret”.`);
    expect(refusal(`missing`, `/home/ada/nope`)).toBe(`“nope” doesn't exist.`);
    expect(refusal(`notFolder`, `/home/ada/notes.md`)).toBe(`“notes.md” is a file, not a folder.`);
    expect(refusal(`loop`, `/tmp/self`)).toBe(`“self” is a link that leads back to itself.`);
    expect(refusalWords({ kind: `wrongKind`, path: `/home/ada/code`, detail: `` }, `file`)).toBe(`“code” is a folder, not a file.`);
    expect(refusal(`unreadable`, `/`)).toBe(`“/” couldn't be read.`);
});

it(`names the places, and lights the deepest one the folder shown is in`, () => {
    const places: PickerPlace[] = [
        { kind: `home`, name: ``, path: `/home/ada` },
        { kind: `drive`, name: `STICK`, path: `/run/media/ada/STICK` },
        { kind: `computer`, name: ``, path: `/` },
    ];
    expect(places.map(placeLabel)).toEqual([`Home`, `STICK`, `File system`]);
    expect(placeOf(places, `/home/ada/code`)?.kind).toBe(`home`);
    expect(placeOf(places, `/home/ada`)?.kind).toBe(`home`);
    expect(placeOf(places, `/home/adam`)?.kind).toBe(`computer`);
    expect(placeOf(places, `/run/media/ada/STICK/photos`)?.kind).toBe(`drive`);
    expect(placeOf(places, `/etc`)?.kind).toBe(`computer`);
});

it(`counts what is listed, and what is hidden beside it`, () => {
    expect(countWords(LISTING)).toBe(`4 items`);
    expect(countWords({ ...LISTING, entries: [ENTRIES[0] ?? folder(`x`)], hidden: 3 })).toBe(`1 item · 3 hidden`);
});

it(`joins and splits paths as Linux writes them`, () => {
    expect(joinPath(`/home/ada`, `code`)).toBe(`/home/ada/code`);
    expect(joinPath(`/`, `etc`)).toBe(`/etc`);
    expect(nameOf(`/home/ada/code`)).toBe(`code`);
    expect(nameOf(`/home/ada/code/`)).toBe(`code`);
    expect(nameOf(`/`)).toBe(`/`);
});
