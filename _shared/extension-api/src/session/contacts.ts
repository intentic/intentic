import type { Disposable } from "../disposable.js";

/* THE PEOPLE AN EXTENSION TALKS WITH, AMONG THE SANDBOX'S CONTACTS (2.112.0): somebody who writes to this sandbox and is no
   sandbox themselves (a visitor of the owner's website) is a row on the Contacts page, under the source's own heading, and
   is read and answered there, beside every other conversation. The host draws the list, the bar over the conversation and
   the count on the Contacts tile; the conversation itself is one of the extension's side views, so it opens in the side
   panel too, beside whatever the reader is at. */

// One of them, in the list's one row grammar. Plain values.
export interface ContactEntry {
    // Unique in the whole app and stable: it is the page's address (`contacts/<id>`), so what a notification opens. Lead it
    // with a word of the extension's own ("webchat:support:4f1c").
    readonly id: string;
    readonly name: string;
    // The last thing said, or what about it needs a look, in one line. Drawn as text, never markup.
    readonly line?: string | undefined;
    // What sort of line it is: something broke, something is happening now. Absent is an ordinary one.
    readonly tone?: "danger" | "link" | undefined;
    // When it last moved, epoch ms: the newest is listed first.
    readonly at: number;
    // Messages of theirs that wait on a person and nobody has read: the row's count, and the Contacts tile's with the rest.
    readonly waiting: number;
    // They still wait on a person, read or not: listed ahead of the rest, and marked when nothing is counted.
    readonly owed?: boolean | undefined;
}

export interface ContactSource {
    // The id of one of this extension's own `contributes.sideViews`: the conversation, whose `input` is `{ contact: <id> }`.
    readonly view: string;
    // The heading its rows stand under ("Visitors").
    readonly label: string;
    // Read inside the host's computed, as a view's badge is: cheap, pure, reading module state a poll keeps. Undefined until
    // that has been read once, so an address of somebody not listed yet is waited for rather than called gone; none for a
    // reader these are not for.
    readonly contacts: () => readonly ContactEntry[] | undefined;
}

export interface ContactsApi {
    // `view` must be one of this extension's declared side views, or the registration throws.
    register(source: ContactSource): Disposable;
}
