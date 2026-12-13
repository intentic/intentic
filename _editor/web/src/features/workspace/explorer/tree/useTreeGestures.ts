import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { isApplePlatform } from "@intentic/ui/keys";
import type { Ref } from "vue";
import { clickIntent } from "../../../../lib/multiSelect";
import { createTypeAhead, typeAheadTarget } from "../../../../lib/files/typeAhead";
import { opensAsFolder } from "../../../../models/workspace/files/archiveEntries";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import { consumeSuppressedClick } from "../transfer/useEntryDrag";
import { type KeyIntent, keyIntent } from "./treeKeys";
import { holdsRows, type MoreRow, type Row } from "./treeRows";
import type { MultiSelect } from "../../../../lib/multiSelect";

// What a press on the tree does: a row's click, double-click and chevron, the tree's background, and the keyboard
// (treeKeys.ts decides, this does). Activation opens a file, expands a folder or an archive, and explains a locked path.

export interface TreeGesturesHost {
    readonly rows: Readonly<Ref<readonly (Row | MoreRow)[]>>;
    readonly order: Readonly<Ref<readonly string[]>>;
    readonly byPath: Readonly<Ref<ReadonlyMap<string, WorkspaceTreeEntry>>>;
    // Dirs with a management surface, which keyboard activation also opens.
    readonly manageableDirs: () => ReadonlySet<string>;
    readonly selecting: MultiSelect;
    readonly pending: (path: string) => boolean;
    readonly toggleExpand: (path: string) => void;
    // An open inline field owns its keys.
    readonly editing: Readonly<Ref<boolean>>;
    readonly beginRename: (path: string) => void;
    readonly requestDelete: () => void;
    // A copy of the selection beside itself, and a move here of what was copied (a Mac's ⌘D and ⌥⌘V).
    readonly transfer: { readonly duplicate: () => Promise<void>; readonly moveHere: () => Promise<void> };
    readonly focusRow: (path: string) => void;
    readonly focusLead: () => Promise<void>;
    // A file to show: a click previews it into one slot, a double-click keeps the tab.
    readonly openFile: (path: string, mode: OpenMode) => void;
    readonly openDirectory: (path: string) => void;
    // The plain click or Enter itself, whatever it opens: the home follows it, so both views mark one entry.
    readonly pick: (entry: WorkspaceTreeEntry) => void;
    // Whether an arrow's move is a pick too: while a cover is read beside the tree, the page follows whatever row the
    // keyboard lands on, so a reader flips through folders with the arrows alone.
    readonly follows?: () => boolean;
    // The selection was dropped, so the home drops its own mark too.
    readonly cleared: () => void;
}

// The keyboard half: treeKeys.ts decides what a key means, this does it. A move of the selection or the cursor takes
// the focus with it. A printable key the tree does not otherwise own is a name being typed (typeAhead.ts), selecting
// the next row it starts.
const treeKeyboard = (host: TreeGesturesHost, activate: (entry: WorkspaceTreeEntry, revealManagedDir: boolean, mode: OpenMode) => void) => {
    const { selection, lead, selectSingle, extendTo, toggleAt } = host.selecting;
    const ACTS: { readonly [K in KeyIntent["kind"]]: (intent: Extract<KeyIntent, { kind: K }>) => void } = {
        select: ({ path }) => {
            selectSingle(path);
            const entry = host.follows?.() === true ? host.byPath.value.get(path) : undefined;
            if (entry !== undefined) {
                host.pick(entry);
            }
            void host.focusLead();
        },
        extend: ({ path }) => {
            extendTo(path);
            void host.focusLead();
        },
        lead: ({ path }) => {
            lead.value = path;
            void host.focusLead();
        },
        toggleExpand: ({ path }) => host.toggleExpand(path),
        toggleSelected: ({ path }) => toggleAt(path),
        activate: ({ entry }) => {
            host.pick(entry);
            activate(entry, true, `preview`);
        },
        rename: ({ path }) => host.beginRename(path),
        deselect: () => {
            selection.value = new Set();
        },
        delete: host.requestDelete,
        selectAll: () => {
            selection.value = new Set(host.order.value);
        },
        duplicate: () => void host.transfer.duplicate(),
        moveHere: () => void host.transfer.moveHere(),
        none: () => undefined,
    };
    const isMac = isApplePlatform();
    const typing = createTypeAhead();
    const nameAt = (path: string): string => host.byPath.value.get(path)?.name ?? ``;
    // Selects the row a typed character lands on; the key is the tree's either way, so a letter bound elsewhere in the
    // window (a review's j and k) never fires while a name is being typed here.
    const typeName = (event: KeyboardEvent, character: string): void => {
        const word = typing.add(character, event.timeStamp);
        const target = typeAheadTarget(host.order.value, nameAt, lead.value, word);
        if (target !== undefined) {
            ACTS.select({ kind: `select`, path: target });
        }
        event.preventDefault();
        event.stopPropagation();
    };
    const onKeydown = (event: KeyboardEvent): void => {
        if (host.editing.value) {
            return;
        }
        // A space inside a word being typed is part of the name, not the selection toggle it is on its own.
        const spaced = event.key === ` ` ? typing.typed(event, event.timeStamp) : undefined;
        if (spaced !== undefined) {
            typeName(event, spaced);
            return;
        }
        const intent = keyIntent(event, {
            rows: host.rows.value,
            order: host.order.value,
            lead: lead.value,
            selected: selection.value.size,
            entryAt: (path) => host.byPath.value.get(path),
            isMac,
        });
        if (intent === undefined) {
            const character = typing.typed(event, event.timeStamp);
            if (character !== undefined) {
                typeName(event, character);
            }
            return;
        }
        (ACTS[intent.kind] as (intent: KeyIntent) => void)(intent);
        event.preventDefault();
        // A chord the tree answered is the tree's alone: a Mac's ⌥↑ to the first row must not also walk the rail.
        if (event.altKey || event.metaKey) {
            event.stopPropagation();
        }
    };
    return onKeydown;
};

// A click that repeats the one before it on the same spot: a double-click's second click, a triple-click's third. The
// first click already toggled the folder, archive or nest under it, so a repeat leaves it as that click did: toggling
// again would shut what a double-click just opened. A click the keyboard made (`detail` 0) is never a repeat.
const repeatsAClick = (event: MouseEvent): boolean => event.detail > 1;

export const useTreeGestures = (host: TreeGesturesHost) => {
    const { anchor, selectSingle, extendTo, toggleAt, clear } = host.selecting;

    // `repeat`: a repeated click (repeatsAClick), which opens a file again but toggles nothing.
    const activate = (entry: WorkspaceTreeEntry, revealManagedDir: boolean, mode: OpenMode, repeat = false): void => {
        // A locked folder opens its explanation like a locked file: there is nothing inside it to expand into.
        if (isLockedWorkspacePath(entry.path)) {
            host.openFile(entry.path, mode);
            return;
        }
        // A zip or tar expands like the folder it holds, rather than opening as a file.
        if (holdsRows(entry)) {
            if (!repeat) {
                host.toggleExpand(entry.path);
            }
            // Keyboard activation (Enter) also reveals a managed dir's operator tab; a plain click just expands.
            if (revealManagedDir && host.manageableDirs().has(entry.path)) {
                host.openDirectory(entry.path);
            }
            return;
        }
        // A placeholder has no file behind it yet; opening one would read a path the daemon doesn't serve.
        if (host.pending(entry.path)) {
            return;
        }
        host.openFile(entry.path, mode);
    };

    // A click arriving while a field is open began in it: a press anywhere else would have blurred it shut first. It is
    // a text selection dragged out of the field, released over the row or the background, and ends nothing.
    const fromOpenField = (): boolean => host.editing.value;

    // Shift ranges and Ctrl/Cmd toggles, neither activating; a plain click selects, picks and activates.
    const onRowClick = (event: MouseEvent, row: Row): void => {
        // The release that ended a drag lands here too; it was a drop, not a click.
        if (consumeSuppressedClick() || fromOpenField()) {
            return;
        }
        const path = row.entry.path;
        host.focusRow(path);
        const intent = clickIntent(event, anchor.value !== null);
        if (intent !== `single`) {
            (intent === `range` ? extendTo : toggleAt)(path);
            return;
        }
        selectSingle(path);
        host.pick(row.entry);
        activate(row.entry, false, `preview`, repeatsAClick(event));
    };
    // Double-click keeps the tab the first click previewed; only a file has anything to keep. A folder or an archive stays
    // as the double-click's first click left it, open if it was shut, since the second click repeats (repeatsAClick).
    const onRowDblClick = (row: Row): void => {
        if (host.pending(row.entry.path)) {
            return;
        }
        if ((row.entry.type === `file` && !opensAsFolder(row.entry)) || isLockedWorkspacePath(row.entry.path)) {
            host.openFile(row.entry.path, `keep`);
        }
    };
    // A nest parent's chevron toggles directly, since its row click opens the file instead of expanding; a repeated click
    // on it toggles nothing, as on a folder's row.
    const onChevronClick = (event: MouseEvent, row: Row): void => {
        if (row.nest === true) {
            event.stopPropagation();
            if (!repeatsAClick(event)) {
                host.toggleExpand(row.entry.path);
            }
        }
    };
    // A click on empty space drops the selection, like clicking a desktop's wallpaper; the lead stays for the keyboard.
    const onBackgroundClick = (): void => {
        if (fromOpenField()) {
            return;
        }
        clear();
        host.cleared();
    };

    const onKeydown = treeKeyboard(host, activate);

    return { onRowClick, onRowDblClick, onChevronClick, onBackgroundClick, onKeydown };
};
