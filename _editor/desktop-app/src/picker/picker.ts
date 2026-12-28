import { invoke } from "@tauri-apps/api/core";
import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { primaryHeld } from "@intentic/ui/keys";

// THE APP'S OWN FILE PICKER, IN THE READER'S WORDS (src-tauri/src/picker.rs lists the disk, windows/picker_card.rs puts
// the card over the window that asked, FilePicker.vue draws it). On Intentic OS every folder or file the app asks for is
// chosen here rather than in GTK's dialog. Pure but for the three calls to the app, so what each key does and what each
// row says are tested without a window.

/** What a pick is for (picker.rs `Want`). */
export type Want = `folder` | `file`;

/** What an entry is, its link followed (picker.rs `Kind`): `other` is a device, a socket, or a link to nowhere. */
export type EntryKind = `folder` | `file` | `other`;

/** One entry of a folder (picker.rs `Entry`). */
export interface PickerEntry {
    readonly name: string;
    readonly kind: EntryKind;
    /** Bytes, for a file. */
    readonly size: number | null;
    /** Last changed, in milliseconds since the epoch. */
    readonly modified: number | null;
    /** A symbolic link, described by what it points to. */
    readonly link: boolean;
    /** A link whose target is missing or leads round in a loop. */
    readonly broken: boolean;
}

/** A folder as the card shows it (picker.rs `Listing`): folders first, then by name. */
export interface PickerListing {
    readonly path: string;
    /** The folder above; null at the top. */
    readonly parent: string | null;
    readonly entries: readonly PickerEntry[];
    /** Hidden entries left out. */
    readonly hidden: number;
    /** More than the app lists at once: the rest are not here. */
    readonly truncated: boolean;
}

/** Why a folder could not be listed, or an answer was refused (picker.rs `RefusalKind`). */
export type RefusalKind = `missing` | `denied` | `notFolder` | `loop` | `unreadable` | `wrongKind`;

export interface PickerRefusal {
    readonly kind: RefusalKind;
    /** The path as the app resolved it. */
    readonly path: string;
    /** What the system said, for the console. */
    readonly detail: string;
}

/** Where a pick can start (picker.rs `PlaceKind`). */
export type PlaceKind = `home` | `drive` | `computer`;

export interface PickerPlace {
    readonly kind: PlaceKind;
    /** A drive's label, model or device; empty for home and the file system, named here. */
    readonly name: string;
    readonly path: string;
}

/** What the app hands the card (picker.rs `Card`), on `window.__INTENTIC_PICK__` before the page runs. */
export interface PickCard {
    readonly want: Want;
    /** Whether several files may be the answer. */
    readonly many: boolean;
    /** The caller's own words over the card ("Choose the folder to keep in sync with …"); null for the plain ask. */
    readonly title: string | null;
    /** The folder it opens on: where the last pick was made, else home. */
    readonly start: string | null;
}

declare global {
    interface Window {
        __INTENTIC_PICK__?: PickCard | null;
    }
}

/** The pick this window was opened for; none in a window that is not the picker (the quit card's). */
export const readPick = (): PickCard | undefined => window.__INTENTIC_PICK__ ?? undefined;

/* THE APP'S THREE ANSWERS (granted to the picker's window alone, capabilities/picker.json). */

/** A call's answer, or what it refused. */
export type Answered<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: PickerRefusal };

/** `call`, its rejection read as the refusal it is: picker.rs rejects these commands only with a `Refusal`, and a failure
 *  of the IPC itself, which rejects with a sentence, is said as a folder that could not be read. */
const asked = async <T>(call: Promise<T>, path: string): Promise<Answered<T>> => {
    try {
        return { ok: true, value: await call };
    } catch (error) {
        // SAFETY: serde's `{ kind, path, detail }` from picker.rs, or a sentence, on which `kind` reads as undefined.
        const refused = error as Partial<PickerRefusal> | null;
        const kind = refused?.kind;
        return {
            ok: false,
            refusal:
                kind === undefined
                    ? { kind: `unreadable`, path, detail: String(error) }
                    : { kind, path: refused?.path ?? path, detail: refused?.detail ?? `` },
        };
    }
};

export const pickerPlaces = (): Promise<PickerPlace[]> => invoke(`picker_places`);
/** `path` as typed or pressed, taken from `from` when relative. */
export const pickerList = (path: string, from: string | null, hidden: boolean): Promise<Answered<PickerListing>> =>
    asked(invoke<PickerListing>(`picker_list`, { path, from, hidden }), path);
/** The answer, which closes the card: the paths chosen, none for nothing. One of the wrong kind is refused, and the card
 *  stays up to say so. */
export const pickerAnswer = (paths: readonly string[]): Promise<Answered<null>> => asked(invoke<null>(`picker_answer`, { paths }), paths[0] ?? ``);

/* WHAT THE CARD SAYS. */

export const titleOf = (card: PickCard): string =>
    card.title ?? (card.want === `folder` ? t(`desktop.picker.title.folder`) : t(`desktop.picker.title.file`));

/** A refusal in the reader's words, naming the folder's last part rather than its whole path. */
export const refusalWords = (refusal: PickerRefusal, want: Want): string => {
    const name = nameOf(refusal.path) || refusal.path;
    if (refusal.kind === `wrongKind` || refusal.kind === `notFolder`) {
        return t(want === `folder` ? `desktop.picker.refusal.notFolder` : `desktop.picker.refusal.notFile`, { name });
    }
    return t(`desktop.picker.refusal.${refusal.kind}`, { name });
};

export const placeLabel = (place: PickerPlace): string => {
    if (place.kind === `home`) {
        return t(`desktop.picker.place.home`);
    }
    if (place.kind === `computer`) {
        return t(`desktop.picker.place.computer`);
    }
    return place.name;
};

export const PLACE_ICON = { home: `home`, drive: `save`, computer: `server` } as const satisfies Record<PlaceKind, IconName>;

/** The place a folder is in: the deepest one whose path holds it, so a folder on a drive lights the drive, not `/`. */
export const placeOf = (places: readonly PickerPlace[], path: string): PickerPlace | undefined =>
    places
        .filter((place) => path === place.path || path.startsWith(place.path.endsWith(`/`) ? place.path : `${place.path}/`))
        .reduce<PickerPlace | undefined>(
            (deepest, place) => (deepest === undefined || place.path.length > deepest.path.length ? place : deepest),
            undefined,
        );

/** The count under the list: "12 items", with how many are hidden beside it. */
export const countWords = (listing: PickerListing): string => {
    const shown = t(`desktop.picker.count`, { count: listing.entries.length }, listing.entries.length);
    return listing.hidden > 0 ? `${shown} · ${t(`desktop.picker.hiddenCount`, { count: listing.hidden }, listing.hidden)}` : shown;
};

/* ENTRIES. */

/** Whether a row can be chosen or gone into: every folder, and a file when a file is wanted. */
export const selectable = (entry: PickerEntry, want: Want): boolean => entry.kind === `folder` || (want === `file` && entry.kind === `file`);

export const entryIcon = (entry: PickerEntry): IconName => {
    if (entry.broken) {
        return `link-broken`;
    }
    return entry.kind === `folder` ? `folder` : `file`;
};

/** `name` inside `folder`, with one separator between. */
export const joinPath = (folder: string, name: string): string => (folder.endsWith(`/`) ? `${folder}${name}` : `${folder}/${name}`);

/** A path's last part; `/` for the root. */
export const nameOf = (path: string): string => {
    const trimmed = path.length > 1 ? path.replace(/\/+$/, ``) : path;
    return trimmed === `/` ? `/` : (trimmed.split(`/`).pop() ?? ``);
};

/** What the main button would answer with now: a folder pick takes the folder selected, else the one shown; a file
 *  pick takes the file selected, and nothing without one. */
export const chosenOf = (want: Want, listing: PickerListing | undefined, selected: PickerEntry | undefined): string | undefined => {
    if (listing === undefined) {
        return undefined;
    }
    if (want === `folder`) {
        return selected?.kind === `folder` ? joinPath(listing.path, selected.name) : listing.path;
    }
    return selected?.kind === `file` ? joinPath(listing.path, selected.name) : undefined;
};

/** The rows chosen with the one at `at` once row `to` is pressed with Ctrl or Shift held, in a pick of many: that one more
 *  or fewer, or all from the one pressed last. Files alone, for a folder is gone into. */
export const alsoChosen = (
    entries: readonly PickerEntry[],
    chosen: ReadonlySet<number>,
    at: number,
    to: number,
    range: boolean,
): ReadonlySet<number> => {
    const isFile = (index: number): boolean => entries[index]?.kind === `file`;
    const next = new Set(chosen);
    if (range) {
        for (let index = Math.min(at < 0 ? to : at, to); index <= Math.max(at, to); index += 1) {
            next.add(index);
        }
    } else {
        next.add(at);
        if (!next.delete(to)) {
            next.add(to);
        }
    }
    return new Set([...next].filter(isFile));
};

/* KEYS. */

/** The next row a move lands on, skipping rows that cannot be chosen (files in a folder pick); `from` -1 is no row. */
export const moveFrom = (entries: readonly PickerEntry[], want: Want, from: number, by: number): number => {
    const rows = entries.map((entry, index) => (selectable(entry, want) ? index : -1)).filter((index) => index >= 0);
    if (rows.length === 0) {
        return -1;
    }
    if (from < 0) {
        return (by > 0 ? rows.at(0) : rows.at(-1)) ?? -1;
    }
    const at = rows.findIndex((index) => index >= from);
    const here = at < 0 ? rows.length - 1 : at;
    const target = Math.min(rows.length - 1, Math.max(0, here + by));
    return rows[target] ?? -1;
};

/** The first row after `from` (and round again) whose name starts with what was typed, case aside; -1 for none. */
export const typedTo = (entries: readonly PickerEntry[], want: Want, typed: string, from: number): number => {
    const prefix = typed.toLocaleLowerCase();
    if (prefix.length === 0) {
        return -1;
    }
    for (let step = 0; step < entries.length; step++) {
        // One letter again moves on to the next match; more letters refine the row already on.
        const index = (Math.max(from, 0) + (prefix.length === 1 ? step + 1 : step)) % entries.length;
        const entry = entries[index];
        if (entry !== undefined && selectable(entry, want) && entry.name.toLocaleLowerCase().startsWith(prefix)) {
            return index;
        }
    }
    return -1;
};

/** What a key does on the list. */
export type KeyAction =
    | { readonly kind: `move`; readonly to: number }
    /** Into the folder selected, or a file selected chosen. */
    | { readonly kind: `open` }
    | { readonly kind: `up` }
    /** The main button. */
    | { readonly kind: `choose` }
    | { readonly kind: `cancel` }
    /** To the path field, with what was typed to start it (`/` or `~`), or nothing. */
    | { readonly kind: `path`; readonly typed: string }
    | { readonly kind: `hidden` }
    | { readonly kind: `type`; readonly letter: string }
    | { readonly kind: `none` };

/** The part of a key press a decision reads. */
export interface KeyPress {
    readonly key: string;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly metaKey: boolean;
}

/** Rows each key moves by. */
const PAGE = 10;
const MOVES = new Map<string, number>([
    [`ArrowDown`, 1],
    [`ArrowUp`, -1],
    [`PageDown`, PAGE],
    [`PageUp`, -PAGE],
]);
const NONE: KeyAction = { kind: `none` };

/** The keys that act whatever else is held: Escape, Enter, going up and in, the path, hidden files. */
const commandAction = (press: KeyPress, at: number): KeyAction | undefined => {
    const { key } = press;
    const command = primaryHeld(press);
    if (key === `Escape`) {
        return { kind: `cancel` };
    }
    if (key === `Enter`) {
        return command || at < 0 ? { kind: `choose` } : { kind: `open` };
    }
    if ((press.altKey && key === `ArrowUp`) || key === `Backspace`) {
        return { kind: `up` };
    }
    if (press.altKey && key === `ArrowDown`) {
        return at < 0 ? NONE : { kind: `open` };
    }
    if (command && key.toLowerCase() === `l`) {
        return { kind: `path`, typed: `` };
    }
    if (command && key.toLowerCase() === `h`) {
        return { kind: `hidden` };
    }
    return undefined;
};

/** The arrows, Page Up and Down, and Home and End (from no row: the first going down, the last going up). */
const moveAction = (key: string, entries: readonly PickerEntry[], want: Want, at: number): KeyAction | undefined => {
    const by = MOVES.get(key);
    const to =
        key === `Home` || key === `End`
            ? moveFrom(entries, want, -1, key === `Home` ? 1 : -1)
            : by === undefined
              ? undefined
              : moveFrom(entries, want, at, by);
    if (to === undefined) {
        return undefined;
    }
    return to < 0 ? NONE : { kind: `move`, to };
};

/** A character typed: `/` or `~` starts a path, anything else jumps to a name. */
const typingAction = (key: string): KeyAction => {
    if (key === `/` || key === `~`) {
        return { kind: `path`, typed: key };
    }
    return key.length === 1 && key !== ` ` ? { kind: `type`, letter: key } : NONE;
};

/** What a key does while the list has the keys (the path field keeps its own but for Escape). The file manager's own:
 *  arrows, Home and End, Page Up and Down; Enter goes in (or chooses a file), Ctrl+Enter chooses; Backspace or Alt+Up
 *  goes up; Ctrl+L, `/` or `~` goes to the path; Ctrl+H shows hidden files; a letter jumps to a name. */
export const keyAction = (press: KeyPress, entries: readonly PickerEntry[], want: Want, at: number): KeyAction => {
    const plain = !(press.ctrlKey || press.metaKey || press.altKey);
    return commandAction(press, at) ?? (plain ? (moveAction(press.key, entries, want, at) ?? typingAction(press.key)) : NONE);
};
