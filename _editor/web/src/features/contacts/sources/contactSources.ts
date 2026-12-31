import type { ContactEntry, ContactSource } from "@intentic/extension-api";
import { extensionSideViewId } from "../../../workbench/side/sideViews";
import { type RegisteredSource, rowsOf, viewSources } from "../../../workbench/views/viewSources";

/* THE CONTACTS AN EXTENSION BRINGS (2026-12-31): whoever writes to this sandbox and is no sandbox themselves, a visitor of the
   owner's website first of all. What each extension handed `api.contacts.register`, as the list, the page and the tile read
   it: a group of rows under the source's own heading, each opening the source's side view as its conversation. */

// the sources the extensions registered, retired by whoever registered them, like the view registry
const sources = viewSources<ContactSource>();
export const registerContactSource = sources.register;

export interface ContactGroup {
    // Unique across sources: the side view its conversations are, by the id the side panel knows it under.
    readonly sideView: string;
    readonly label: string;
    // Whoever still waits on a person first, then the newest.
    readonly entries: readonly ContactEntry[];
}

const groupOf = (entry: RegisteredSource<ContactSource>): ContactGroup => ({
    sideView: extensionSideViewId(entry.owner, entry.source.view),
    label: entry.source.label,
    entries: rowsOf(entry, (source) => source.contacts() ?? []).toSorted((left, right) => Number(right.owed === true) - Number(left.owed === true) || right.at - left.at),
});

/** Every source's contacts, one group each, and whether each has read its own yet. */
export interface SourcedContacts {
    readonly groups: readonly ContactGroup[];
    readonly read: boolean;
}
export const contactGroups = (): SourcedContacts => ({
    groups: sources.all().map(groupOf),
    // A source that throws has nothing coming: its rows are none, and the page does not wait for them.
    read: sources.all().every((entry) => rowsOf(entry, (source) => (source.contacts() === undefined ? [`unread`] : [])).length === 0),
});

/** What of theirs waits on a person unread: the Contacts tile's count, beside the contacts' own. */
export const contactsWaiting = (): number => contactGroups().groups.reduce((sum, group) => sum + group.entries.reduce((of, entry) => of + entry.waiting, 0), 0);

// Rows of one group drawn before "Show all": a busy website has more visitors than the sandbox has contacts, whose rows
// stand under these.
const DRAWN = 5;

/** The rows a group draws folded: everybody who waits on a person, the one that is open, and the newest of the rest. */
export const foldedEntries = (entries: readonly ContactEntry[], picked: string | undefined): readonly ContactEntry[] => {
    const owed = entries.filter((entry) => entry.owed === true).length;
    const drawn = new Set(entries.slice(0, Math.max(DRAWN, owed)));
    return entries.filter((entry) => drawn.has(entry) || entry.id === picked);
};
