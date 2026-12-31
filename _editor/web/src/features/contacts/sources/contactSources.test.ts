import type { ContactEntry } from "@intentic/extension-api";
import { contactGroups, contactsWaiting, foldedEntries, registerContactSource } from "./contactSources";

/* The contacts an extension brings: who is listed first, what the tile counts, and what one that fails costs. */

const entry = (id: string, at: number, extra: Partial<ContactEntry> = {}): ContactEntry => ({ id, name: id, at, waiting: 0, ...extra });
const held: { dispose: () => void }[] = [];
const list = (view: string, contacts: () => readonly ContactEntry[] | undefined): void => {
    held.push(registerContactSource(`acme.site`, { view, label: view, contacts }));
};
afterEach(() => {
    for (const handle of held.splice(0)) {
        handle.dispose();
    }
    jest.restoreAllMocks();
});

it(`lists whoever waits on a person first, then the newest, and counts what of theirs is unread`, () => {
    list(`visitor`, () => [entry(`old`, 1), entry(`asks`, 2, { owed: true, waiting: 2 }), entry(`new`, 9), entry(`read`, 3, { owed: true })]);
    const { groups, read } = contactGroups();
    expect([groups[0]?.sideView, groups[0]?.entries.map(({ id }) => id), read]).toEqual([`acme.site/visitor`, [`read`, `asks`, `new`, `old`], true]);
    expect(contactsWaiting()).toBe(2);
});

it(`folds a busy group to everybody who waits, the one that is open and the newest few`, () => {
    const many = Array.from({ length: 9 }, (_, at) => entry(`v${at}`, 100 - at));
    expect(foldedEntries(many, `v8`).map(({ id }) => id)).toEqual([`v0`, `v1`, `v2`, `v3`, `v4`, `v8`]);
    const asking = Array.from({ length: 7 }, (_, at) => entry(`w${at}`, 100 - at, { owed: true }));
    expect(foldedEntries([...asking, ...many], undefined)).toEqual(asking);
});

it(`waits for a source that has read nothing yet, and never for one that throws`, () => {
    list(`visitor`, () => undefined);
    expect(contactGroups()).toEqual({ groups: [{ sideView: `acme.site/visitor`, label: `visitor`, entries: [] }], read: false });
    held.splice(0).forEach((handle) => handle.dispose());
    jest.spyOn(console, `error`).mockImplementation(() => undefined);
    list(`visitor`, () => {
        throw new Error(`broken`);
    });
    expect([contactGroups().read, contactsWaiting()]).toEqual([true, 0]);
});
