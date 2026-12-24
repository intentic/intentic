import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { type KeyIntent, type KeyPress, keyIntent, type KeyView } from "./treeKeys";
import type { MoreRow, Row } from "./treeRows";

// Pins what every key the tree owns means, as a value, for each place the lead can stand, and that a key it doesn't own
// is left to the page: arrows and Home/End travel, Right and Left open, close and climb, and the verbs name their target.

const entry = (path: string, type: "file" | "dir"): WorkspaceTreeEntry => ({ name: path.slice(path.lastIndexOf(`/`) + 1), path, type });
const SRC = entry(`src`, `dir`);
const API = entry(`src/api`, `dir`);
const MAIN = entry(`src/main.ts`, `file`);
const PKG = entry(`package.json`, `file`);
const README = entry(`README.md`, `file`);
// src open over api (closed) and main.ts, a closed nest parent, a file, and a marker the arrows never land on.
const ROWS: readonly (Row | MoreRow)[] = [
    { entry: SRC, depth: 0, isExpanded: true },
    { entry: API, depth: 1, isExpanded: false },
    { entry: MAIN, depth: 1, isExpanded: false },
    { entry: PKG, depth: 0, isExpanded: false, nest: true },
    { entry: README, depth: 0, isExpanded: false },
    { more: 4, depth: 0, key: `#root-more` },
];
const ORDER = [`src`, `src/api`, `src/main.ts`, `package.json`, `README.md`];
const INDEX = new Map([SRC, API, MAIN, PKG, README].map((item) => [item.path, item]));

const view = (lead: string | null, over: Partial<KeyView> = {}): KeyView => ({
    rows: ROWS,
    order: ORDER,
    lead,
    selected: 1,
    entryAt: (path) => INDEX.get(path),
    isMac: false,
    ...over,
});
const mac = (lead: string | null, over: Partial<KeyView> = {}): KeyView => view(lead, { isMac: true, ...over });
const press = (key: string, mods: Partial<Omit<KeyPress, `key`>> = {}): KeyPress => ({
    key,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...mods,
});
const NONE: KeyIntent = { kind: `none` };
const select = (path: string): KeyIntent => ({ kind: `select`, path });
const extend = (path: string): KeyIntent => ({ kind: `extend`, path });
const shift = { shiftKey: true };
const ctrl = { ctrlKey: true };
const meta = { metaKey: true };
const alt = { altKey: true };
type Case = readonly [what: string, press: KeyPress, view: KeyView, intent: KeyIntent | undefined];

const OPEN_EMPTY: readonly (Row | MoreRow)[] = [
    { entry: SRC, depth: 0, isExpanded: true },
    { more: 3, depth: 1, key: `src#more` },
];

it.each<Case>([
    [`↓ steps down`, press(`ArrowDown`), view(`src`), select(`src/api`)],
    [`↑ stops at the top`, press(`ArrowUp`), view(`src`), select(`src`)],
    [`↓ stops at the bottom, never on a marker`, press(`ArrowDown`), view(`README.md`), select(`README.md`)],
    [`↓ lands on the first row from no lead`, press(`ArrowDown`), view(null), select(`src`)],
    [`↑ lands on the last row from no lead`, press(`ArrowUp`), view(null), select(`README.md`)],
    [`↓ goes nowhere in an empty tree`, press(`ArrowDown`), view(null, { order: [] }), NONE],
    [`⇧↓ widens`, press(`ArrowDown`, shift), view(`src`), extend(`src/api`)],
    [`Ctrl+↓ moves the cursor alone`, press(`ArrowDown`, ctrl), view(`src`), { kind: `lead`, path: `src/api` }],
    [`Shift wins over Ctrl`, press(`ArrowDown`, { ...shift, ...ctrl }), view(`src`), extend(`src/api`)],
    [`Alt+↓ is the shell's, which walks the rail on it`, press(`ArrowDown`, alt), view(`src`), undefined],
    [`Home`, press(`Home`), view(`README.md`), select(`src`)],
    [`⇧End widens to the end`, press(`End`, shift), view(`src`), extend(`README.md`)],
    [`Home in an empty tree`, press(`Home`), view(null, { order: [] }), NONE],
    [`→ opens a closed folder`, press(`ArrowRight`), view(`src/api`), { kind: `toggleExpand`, path: `src/api` }],
    [`→ opens a closed nest`, press(`ArrowRight`), view(`package.json`), { kind: `toggleExpand`, path: `package.json` }],
    [`→ steps into an open folder`, press(`ArrowRight`), view(`src`), select(`src/api`)],
    [`→ on a file`, press(`ArrowRight`), view(`README.md`), NONE],
    [`→ on an open folder with only a marker under it`, press(`ArrowRight`), view(`src`, { rows: OPEN_EMPTY }), NONE],
    [`→ on a lead that is not a row`, press(`ArrowRight`), view(`src/api/routes.ts`), NONE],
    [`← closes an open folder`, press(`ArrowLeft`), view(`src`), { kind: `toggleExpand`, path: `src` }],
    [`← climbs to the nearest shallower row`, press(`ArrowLeft`), view(`src/main.ts`), select(`src`)],
    [`← at the top`, press(`ArrowLeft`), view(`README.md`), NONE],
    [`Space toggles the lead`, press(` `), view(`src/main.ts`), { kind: `toggleSelected`, path: `src/main.ts` }],
    [`Enter opens`, press(`Enter`), view(`src/main.ts`), { kind: `activate`, entry: MAIN }],
    [`Enter on a lead that is gone`, press(`Enter`), view(`gone.ts`), NONE],
    [`F2 renames`, press(`F2`), view(`src/main.ts`), { kind: `rename`, path: `src/main.ts` }],
    [`F2 on several`, press(`F2`), view(`src/main.ts`, { selected: 2 }), NONE],
    [`Escape`, press(`Escape`), view(null), { kind: `deselect` }],
    [`Delete`, press(`Delete`), view(null), { kind: `delete` }],
    [`Ctrl+A`, press(`a`, ctrl), view(null), { kind: `selectAll` }],
    [`a letter is the page's`, press(`a`), view(`src`), undefined],
    [`Ctrl+C is the clipboard's`, press(`c`, ctrl), view(`src`), undefined],
    [`a bare ⌫ deletes nothing`, press(`Backspace`), view(`src`), undefined],
    [`Ctrl+D is the browser's`, press(`d`, { ...ctrl, code: `KeyD` }), view(`src/main.ts`), undefined],
])(`%s`, (_, key, at, intent) => {
    expect(keyIntent(key, at)).toEqual(intent);
});

// A MacBook has no Delete key and its F2 is behind fn, so a Mac's tree answers as Finder does.
describe(`on a Mac`, () => {
    it.each<Case>([
        [`↩ renames`, press(`Enter`), mac(`src/main.ts`), { kind: `rename`, path: `src/main.ts` }],
        [`↩ on several`, press(`Enter`), mac(`src/main.ts`, { selected: 2 }), NONE],
        [`Space previews`, press(` `), mac(`src/main.ts`), { kind: `activate`, entry: MAIN }],
        [`⌘↓ opens`, press(`ArrowDown`, meta), mac(`src/main.ts`), { kind: `activate`, entry: MAIN }],
        [`⌘↑ goes up to the folder`, press(`ArrowUp`, meta), mac(`src/main.ts`), select(`src`)],
        [`⌘↑ at the top`, press(`ArrowUp`, meta), mac(`src`), NONE],
        [`⌥↓ jumps to the last row`, press(`ArrowDown`, alt), mac(`src`), select(`README.md`)],
        [`⌘⌫ deletes`, press(`Backspace`, meta), mac(`src/main.ts`), { kind: `delete` }],
        [`a bare ⌫ does not`, press(`Backspace`), mac(`src/main.ts`), undefined],
        [`⌘D duplicates`, press(`d`, { ...meta, code: `KeyD` }), mac(`src/main.ts`), { kind: `duplicate` }],
        [`⌥⌘V moves, by the key whatever Option typed`, press(`√`, { ...meta, ...alt, code: `KeyV` }), mac(`src`), { kind: `moveHere` }],
        [`⌃A is the text field's`, press(`a`, { ...ctrl, code: `KeyA` }), mac(null), undefined],
        [`⌘V is the clipboard's`, press(`v`, { ...meta, code: `KeyV` }), mac(`src`), undefined],
    ])(`%s`, (_, key, at, intent) => {
        expect(keyIntent(key, at)).toEqual(intent);
    });
});
