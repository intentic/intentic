import type { LocalPlace } from "../app/environments/localHost";
import { nameOf, openedAtMs, otherPlaces, whereOf } from "./places";

const instant = Date.UTC(2026, 8, 28, 10, 0, 0);

// The app writes Unix seconds, and older records milliseconds, numerals or ISO instants; a time it cannot place is
// nothing, rather than 1970.
it.each<[number | string, number | undefined]>([
    [instant / 1000, instant],
    [instant, instant],
    [String(instant / 1000), instant],
    [`2026-09-28T10:00:00Z`, instant],
    [1e11 - 1, (1e11 - 1) * 1000],
    [1e11, 1e11],
    [0, undefined],
    [``, undefined],
    [`last week`, undefined],
])(`reads %p as an instant`, (openedAt, at) => {
    expect(openedAtMs(openedAt)).toBe(at);
});

it.each([
    [`/home/ada/Taxes 2026/`, `Taxes 2026`, `/home/ada`],
    [`/notes.md`, `notes.md`, `/`],
    [`/`, `/`, ``],
    [`C:\\Users\\ada\\Report Q3.docx`, `Report Q3.docx`, `C:\\Users\\ada`],
    [`C:\\notes.md`, `notes.md`, `C:\\`],
    [`E:\\`, `E:`, ``],
    [`\\\\nas\\share\\plans`, `plans`, `\\\\nas\\share`],
])(`%s is %s, in %s`, (path, name, where) => {
    expect([nameOf(path), whereOf(path)]).toEqual([name, where]);
});

it(`offers the other folders opened here: never the one shown, however it is spelled, nor a document`, () => {
    const place = (path: string, folder = true): LocalPlace => ({ path, folder, openedAt: 1_790_000_000, exists: true, sandbox: false });
    const recents = [place(`C:\\Users\\ada\\local`), place(`C:\\Users\\ada\\Taxes`), place(`C:\\Users\\ada\\notes.md`, false), place(`D:\\local`)];
    expect(otherPlaces(recents, `C:/Users/ada/local/`).map((kept) => kept.path)).toEqual([`C:\\Users\\ada\\Taxes`, `D:\\local`]);
});
