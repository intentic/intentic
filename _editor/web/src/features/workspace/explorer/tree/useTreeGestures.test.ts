import { STATE_DIR } from "@intentic/constants";
import "@intentic/testing/dom";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { computed, effectScope, ref, shallowRef } from "vue";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import { beginEntryDrag } from "../transfer/useEntryDrag";
import type { MoreRow, Row } from "./treeRows";
import { useTreeGestures } from "./useTreeGestures";
import { useMultiSelect } from "../../../../lib/multiSelect";

// Pins what a press on the tree does: a click selects, picks and activates, Shift and Ctrl only select, a double-click
// keeps a file, a nest's chevron toggles it, the background drops the selection, and each key's intent is carried out.

const entry = (path: string, type: "file" | "dir"): WorkspaceTreeEntry => ({ name: path.slice(path.lastIndexOf(`/`) + 1), path, type });
const SRC = entry(`src`, `dir`);
const MAIN = entry(`src/main.ts`, `file`);
const PKG = entry(`package.json`, `file`);
const ZIP = entry(`bundle.zip`, `file`);
const AUTH = entry(`${STATE_DIR}/secrets/auth`, `dir`);
const NOTES = entry(`notes.md`, `file`);
const README = entry(`README.md`, `file`);
const ROWS: readonly (Row | MoreRow)[] = [
    { entry: SRC, depth: 0, isExpanded: true },
    { entry: MAIN, depth: 1, isExpanded: false },
    { entry: PKG, depth: 0, isExpanded: false, nest: true },
    { entry: ZIP, depth: 0, isExpanded: false },
    { entry: AUTH, depth: 0, isExpanded: false },
    { entry: NOTES, depth: 0, isExpanded: false },
    { entry: README, depth: 0, isExpanded: false },
];
const rowOf = (target: WorkspaceTreeEntry): Row => ROWS.find((row): row is Row => !(`more` in row) && row.entry === target) as Row;

// `follows`: a cover is read beside the tree, so an arrow's move picks the row it lands on.
const gesturesOver = (follows = false) => {
    const rows = shallowRef(ROWS);
    const order = computed(() => rows.value.flatMap((row) => (`more` in row ? [] : [row.entry.path])));
    const done: string[] = [];
    // What is open, flipped by each toggle as the tree's own expansion would be.
    const expanded = new Set(ROWS.flatMap((row) => (`more` in row || !row.isExpanded ? [] : [row.entry.path])));
    const host = {
        rows,
        order,
        byPath: shallowRef(new Map([SRC, MAIN, PKG, ZIP, AUTH, NOTES, README].map((item) => [item.path, item]))),
        manageableDirs: () => new Set([`src`]),
        pending: (path: string) => path === `notes.md`,
        toggleExpand: jest.fn((path: string) => {
            done.push(`toggle ${path}`);
            if (!expanded.delete(path)) {
                expanded.add(path);
            }
        }),
        editing: ref(false),
        beginRename: jest.fn((path: string) => done.push(`rename ${path}`)),
        requestDelete: jest.fn(() => done.push(`delete`)),
        transfer: {
            duplicate: jest.fn(async () => void done.push(`duplicate`)),
            moveHere: jest.fn(async () => void done.push(`move here`)),
        },
        focusRow: jest.fn((path: string) => done.push(`focus ${path}`)),
        focusLead: jest.fn(() => {
            done.push(`focus lead`);
            return Promise.resolve();
        }),
        openFile: jest.fn((path: string, mode: OpenMode) => done.push(`open ${path} ${mode}`)),
        openDirectory: jest.fn((path: string) => done.push(`manage ${path}`)),
        pick: jest.fn((picked: WorkspaceTreeEntry) => done.push(`pick ${picked.path}`)),
        cleared: jest.fn(() => done.push(`cleared`)),
        follows: () => follows,
    };
    const { selecting, gestures } = effectScope().run(() => {
        const selection = useMultiSelect(order);
        return { selecting: selection, gestures: useTreeGestures({ ...host, selecting: selection }) };
    })!;
    const state = () => ({ selected: [...selecting.selection.value], anchor: selecting.anchor.value, lead: selecting.lead.value });
    return { gestures, selecting, host, done, state, expanded };
};
const click = (mods: MouseEventInit = {}): MouseEvent => new MouseEvent(`click`, { bubbles: true, ...mods });
const key = (name: string, mods: KeyboardEventInit = {}): KeyboardEvent => new KeyboardEvent(`keydown`, { key: name, cancelable: true, ...mods });

afterEach(() => {
    Reflect.deleteProperty(document, `elementFromPoint`);
});

describe(`a click on a row`, () => {
    it(`focuses and selects it, picks it, then opens a file as a peek, or toggles a folder`, () => {
        const { gestures, done, state } = gesturesOver();

        gestures.onRowClick(click(), rowOf(MAIN));
        expect([done, state()]).toEqual([
            [`focus src/main.ts`, `pick src/main.ts`, `open src/main.ts preview`],
            { selected: [`src/main.ts`], anchor: `src/main.ts`, lead: `src/main.ts` },
        ]);

        done.length = 0;
        gestures.onRowClick(click(), rowOf(SRC));
        gestures.onRowClick(click(), rowOf(ZIP));
        expect(done).toEqual([`focus src`, `pick src`, `toggle src`, `focus bundle.zip`, `pick bundle.zip`, `toggle bundle.zip`]);
    });

    it(`opens a locked path's explanation instead of expanding it, and nothing for a row still arriving`, () => {
        const { gestures, done } = gesturesOver();

        gestures.onRowClick(click(), rowOf(AUTH));
        gestures.onRowClick(click(), rowOf(NOTES));
        expect(done).toEqual([
            `focus .intentic/secrets/auth`,
            `pick .intentic/secrets/auth`,
            `open .intentic/secrets/auth preview`,
            `focus notes.md`,
            `pick notes.md`,
        ]);
    });

    it(`ranges from the anchor with Shift and toggles with Ctrl or Cmd, opening nothing`, () => {
        const { gestures, done, state } = gesturesOver();
        gestures.onRowClick(click({ shiftKey: true }), rowOf(PKG));
        expect(done.at(-1)).toBe(`open package.json preview`);

        done.length = 0;
        gestures.onRowClick(click({ shiftKey: true }), rowOf(MAIN));
        expect([done, state()]).toEqual([
            [`focus src/main.ts`],
            { selected: [`src/main.ts`, `package.json`], anchor: `package.json`, lead: `src/main.ts` },
        ]);

        gestures.onRowClick(click({ metaKey: true }), rowOf(README));
        gestures.onRowClick(click({ ctrlKey: true }), rowOf(PKG));
        expect([done, state()]).toEqual([
            [`focus src/main.ts`, `focus README.md`, `focus package.json`],
            { selected: [`src/main.ts`, `README.md`], anchor: `package.json`, lead: `package.json` },
        ]);
    });

    it(`is not a click at all when it is the release that ended a drag`, () => {
        const { gestures, done, state } = gesturesOver();
        document.elementFromPoint = () => null;
        beginEntryDrag(new PointerEvent(`pointerdown`, { button: 0, clientX: 0, clientY: 0 }), { paths: [`README.md`], onDrop: () => undefined });
        window.dispatchEvent(new PointerEvent(`pointermove`, { cancelable: true, clientX: 60, clientY: 60 }));
        window.dispatchEvent(new PointerEvent(`pointerup`));

        gestures.onRowClick(click(), rowOf(README));
        expect([done, state().selected]).toEqual([[], []]);
    });

    // A press anywhere else blurs the field shut before its click; one arriving with the field open began inside it.
    it(`is not a click at all when it is a text selection dragged out of an open name field`, () => {
        const { gestures, selecting, host, done, state } = gesturesOver();
        selecting.selectSingle(`README.md`);
        host.editing.value = true;

        gestures.onRowClick(click(), rowOf(README));
        gestures.onRowClick(click(), rowOf(MAIN));
        gestures.onBackgroundClick();
        expect([done, state().selected]).toEqual([[], [`README.md`]]);
    });
});

describe(`the other presses`, () => {
    // A browser's double-click is a click, a second click counting 2 and a dblclick; a triple-click adds a third click.
    it(`opens a double-clicked folder or archive and leaves it open, toggling it once`, () => {
        const { gestures, host, done, expanded } = gesturesOver();
        // The folder starts open; a single click shuts it, so the double-click below starts from a shut folder.
        gestures.onRowClick(click({ detail: 1 }), rowOf(SRC));
        host.toggleExpand.mockClear();
        done.length = 0;

        for (const target of [SRC, ZIP]) {
            gestures.onRowClick(click({ detail: 1 }), rowOf(target));
            gestures.onRowClick(click({ detail: 2 }), rowOf(target));
            gestures.onRowDblClick(rowOf(target));
        }
        gestures.onRowClick(click({ detail: 3 }), rowOf(ZIP));
        expect([[...expanded], host.toggleExpand.mock.calls]).toEqual([
            [`src`, `bundle.zip`],
            [[`src`], [`bundle.zip`]],
        ]);
        expect(done).toEqual([
            `focus src`,
            `pick src`,
            `toggle src`,
            `focus src`,
            `pick src`,
            `focus bundle.zip`,
            `pick bundle.zip`,
            `toggle bundle.zip`,
            `focus bundle.zip`,
            `pick bundle.zip`,
            `focus bundle.zip`,
            `pick bundle.zip`,
        ]);
    });

    it(`previews a double-clicked file on each click and keeps it on the double-click`, () => {
        const { gestures, done } = gesturesOver();

        gestures.onRowClick(click({ detail: 1 }), rowOf(MAIN));
        gestures.onRowClick(click({ detail: 2 }), rowOf(MAIN));
        gestures.onRowDblClick(rowOf(MAIN));
        expect(done.filter((step) => step.startsWith(`open`))).toEqual([
            `open src/main.ts preview`,
            `open src/main.ts preview`,
            `open src/main.ts keep`,
        ]);
    });

    it(`keeps a double-clicked file or locked path, and leaves a folder, an archive or an arriving row alone`, () => {
        const { gestures, done } = gesturesOver();

        for (const target of [MAIN, SRC, ZIP, AUTH, NOTES]) {
            gestures.onRowDblClick(rowOf(target));
        }
        expect(done).toEqual([`open src/main.ts keep`, `open .intentic/secrets/auth keep`]);
    });

    it(`toggles a nest from its chevron without the row hearing, and lets a folder's chevron through to the row`, () => {
        const { gestures, done } = gesturesOver();
        const onNest = click();
        const onFolder = click();

        gestures.onChevronClick(onNest, rowOf(PKG));
        gestures.onChevronClick(onFolder, rowOf(SRC));
        expect([done, onNest.cancelBubble, onFolder.cancelBubble]).toEqual([[`toggle package.json`], true, false]);
    });

    it(`toggles a nest once on a double-click of its chevron, still without the row hearing`, () => {
        const { gestures, done, expanded } = gesturesOver();
        const second = click({ detail: 2 });

        gestures.onChevronClick(click({ detail: 1 }), rowOf(PKG));
        gestures.onChevronClick(second, rowOf(PKG));
        expect([done, [...expanded], second.cancelBubble]).toEqual([[`toggle package.json`], [`src`, `package.json`], true]);
    });

    it(`drops the selection and its anchor on a background click, keeping the lead, and says it did`, () => {
        const { gestures, selecting, done, state } = gesturesOver();
        selecting.selectSingle(`README.md`);

        gestures.onBackgroundClick();
        expect([state(), done]).toEqual([{ selected: [], anchor: null, lead: `README.md` }, [`cleared`]]);
    });
});

describe(`the keyboard`, () => {
    it(`moves the selection or the cursor and takes the focus with it`, () => {
        const { gestures, selecting, done, state } = gesturesOver();
        selecting.selectSingle(`src`);

        gestures.onKeydown(key(`ArrowDown`));
        expect([state(), done]).toEqual([{ selected: [`src/main.ts`], anchor: `src/main.ts`, lead: `src/main.ts` }, [`focus lead`]]);
        gestures.onKeydown(key(`ArrowDown`, { ctrlKey: true }));
        gestures.onKeydown(key(` `));
        expect(state()).toEqual({ selected: [`src/main.ts`, `package.json`], anchor: `package.json`, lead: `package.json` });
        gestures.onKeydown(key(`End`, { shiftKey: true }));
        expect(state().selected).toEqual([`package.json`, `bundle.zip`, `.intentic/secrets/auth`, `notes.md`, `README.md`]);
    });

    it(`picks the row a bare arrow lands on while a cover is read beside the tree, and no row a widening lands on`, () => {
        const { gestures, selecting, done } = gesturesOver(true);
        selecting.selectSingle(`src`);

        gestures.onKeydown(key(`ArrowDown`));
        gestures.onKeydown(key(`ArrowDown`, { shiftKey: true }));
        gestures.onKeydown(key(`Home`));
        expect(done).toEqual([`pick src/main.ts`, `focus lead`, `focus lead`, `pick src`, `focus lead`]);
    });

    it(`activates the lead on Enter as a click would, and also opens a managed folder's panel`, () => {
        const { gestures, selecting, done } = gesturesOver();
        selecting.selectSingle(`src`);

        gestures.onKeydown(key(`Enter`));
        expect(done).toEqual([`pick src`, `toggle src`, `manage src`]);
    });

    it(`deselects keeping the lead, selects all, renames and deletes, each kept from the page`, () => {
        const { gestures, selecting, done, state } = gesturesOver();
        selecting.selectSingle(`README.md`);
        const escape = key(`Escape`);

        gestures.onKeydown(escape);
        expect([state(), escape.defaultPrevented]).toEqual([{ selected: [], anchor: `README.md`, lead: `README.md` }, true]);
        // The primary modifier: Ctrl here, where the suite runs on no Apple platform.
        gestures.onKeydown(key(`a`, { ctrlKey: true }));
        expect(state().selected).toEqual([`src`, `src/main.ts`, `package.json`, `bundle.zip`, `.intentic/secrets/auth`, `notes.md`, `README.md`]);
        gestures.onKeydown(key(`Delete`));
        selecting.selectSingle(`README.md`);
        gestures.onKeydown(key(`F2`));
        expect(done).toEqual([`delete`, `rename README.md`]);
    });

    it(`leaves the page every key it does not own, and every key while a name is being typed`, () => {
        const { gestures, host, selecting, done } = gesturesOver();
        selecting.selectSingle(`src`);
        const tab = key(`Tab`);
        gestures.onKeydown(tab);

        host.editing.value = true;
        const typed = key(`ArrowDown`);
        gestures.onKeydown(typed);
        expect([tab.defaultPrevented, typed.defaultPrevented, done, selecting.lead.value]).toEqual([false, false, [], `src`]);
    });
});

describe(`typing a name`, () => {
    // A press at a given moment, so the pause that ends a word is the test's to say.
    const typed = (name: string, at: number): KeyboardEvent => Object.defineProperty(key(name), `timeStamp`, { value: at });

    it(`selects the next row it starts, keeping a longer word in place and wrapping round`, () => {
        const { gestures, selecting, state } = gesturesOver();
        selecting.selectSingle(`src`);
        const n = typed(`n`, 1000);

        gestures.onKeydown(n);
        expect([state().selected, n.defaultPrevented, n.cancelBubble]).toEqual([[`notes.md`], true, true]);
        gestures.onKeydown(typed(`o`, 1100));
        gestures.onKeydown(typed(`t`, 1200));
        expect(state().selected).toEqual([`notes.md`]);

        // After a pause a letter starts a new word, searching on from the selection and wrapping round to the top.
        gestures.onKeydown(typed(`s`, 3000));
        expect(state().selected).toEqual([`src`]);
    });

    it(`takes a space inside a word as part of the name, and a lone space as the toggle it is`, () => {
        const { gestures, selecting, state } = gesturesOver();
        selecting.selectSingle(`src`);
        gestures.onKeydown(typed(`r`, 1000));
        gestures.onKeydown(typed(` `, 1100));
        expect(state().selected).toEqual([`README.md`]);

        gestures.onKeydown(typed(` `, 5000));
        expect(state().selected).toEqual([]);
    });
});
