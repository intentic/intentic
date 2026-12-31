import { STATE_DIR } from "@intentic/constants";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { quickOf } from "@intentic/ui";
import { type EntryMenuInput, type EntryVerbs, entryMenuItems } from "../entryMenu";

const file: WorkspaceTreeEntry = { name: `a.ts`, path: `src/a.ts`, type: `file` };
const zip: WorkspaceTreeEntry = { name: `site.zip`, path: `drops/site.zip`, type: `file` };
const dir: WorkspaceTreeEntry = { name: `src`, path: `src`, type: `dir`, children: [] };

const verbs = (): EntryVerbs => ({
    newFile: jest.fn(),
    newFolder: jest.fn(),
    rename: jest.fn(),
    extract: jest.fn(),
    keepFolder: jest.fn(),
    remove: jest.fn(),
    cut: jest.fn(),
    copy: jest.fn(),
    paste: jest.fn(),
    openTerminal: jest.fn(),
    download: jest.fn(),
});
const input = (over: Partial<EntryMenuInput> = {}): EntryMenuInput => ({
    target: file,
    locked: false,
    kept: false,
    canEdit: true,
    archived: false,
    multi: false,
    count: 1,
    barren: false,
    clipboardFull: false,
    verbs: verbs(),
    ...over,
});
// The menu as a reader scans it: labels, the strip's first, with a separator drawn as a rule.
const menu = (over: Partial<EntryMenuInput> = {}): string[] =>
    entryMenuItems(input(over)).flatMap((item) => (item.separator === true ? [`—`] : (quickOf(item) ?? [item]).map((press) => String(press.label))));
const READER = `You can read here. Changing files needs edit access.`;
const ARCHIVE = `Inside an archive: extract it to change anything`;

it(`offers a file its verbs, counts a bulk one and drops Rename from it, and creates in a folder and on the background`, () => {
    expect(menu()).toEqual([`Cut`, `Copy`, `Rename`, `Delete`, `—`, `Download`]);
    expect(menu({ clipboardFull: true })).toEqual([`Cut`, `Copy`, `Paste`, `Rename`, `Delete`, `—`, `Download`]);
    expect(menu({ target: dir })).toEqual([`Cut`, `Copy`, `Rename`, `Delete`, `—`, `New File`, `New Folder`, `Open Terminal`, `—`, `Download as ZIP`]);
    expect(menu({ multi: true, count: 3 })).toEqual([`Cut`, `Copy`, `Delete 3 items`, `—`, `Download 3 items as ZIP`]);
    expect(menu({ target: undefined })).toEqual([`New File`, `New Folder`]);
    expect(menu({ target: undefined, clipboardFull: true })).toEqual([`Paste`, `—`, `New File`, `New Folder`]);
});

// Each row that can only name one kind of entry: where it is offered, and every place it must not be.
const EXTRAS: Partial<EntryMenuInput> = { verbs: { ...verbs(), send: { label: `Send to…`, run: jest.fn() }, ask: jest.fn(), install: jest.fn() } };
it.each<[label: string, on: Partial<EntryMenuInput>, never: readonly Partial<EntryMenuInput>[]]>([
    [`Open Terminal`, { target: dir }, [{ target: file }, { target: dir, multi: true }, { target: dir, canEdit: false }]],
    [`Keep folder`, { target: dir, barren: true }, [{ target: dir }, { target: dir, barren: true, multi: true }, { target: file, barren: true }]],
    // A folder can be named like an archive without being one, and the sandbox can't unpack a .7z.
    [`Extract`, { target: zip }, [{ target: zip, multi: true }, { target: { ...zip, name: `site.7z` } }, { target: { ...dir, name: `site.zip` } }]],
    [`Send to…`, { target: dir, ...EXTRAS }, [{}, { ...EXTRAS, target: undefined }]],
    [`Send to…`, { ...EXTRAS, multi: true, canEdit: false }, [{ ...EXTRAS, locked: true }]],
    [`Ask an agent about this`, { ...EXTRAS, canEdit: false }, [{}, { ...EXTRAS, target: dir }, { ...EXTRAS, multi: true }, { ...EXTRAS, archived: true }]],
    [`Install`, EXTRAS, [{}, { ...EXTRAS, target: dir }, { ...EXTRAS, multi: true }, { ...EXTRAS, archived: true }, { ...EXTRAS, canEdit: false }]],
    // Pasting a cut already moves it.
    [
        `Move Here`,
        { clipboardFull: true, clipboardCopied: true, verbs: { ...verbs(), moveHere: jest.fn() } },
        [{ clipboardFull: true, clipboardCopied: false, verbs: { ...verbs(), moveHere: jest.fn() } }],
    ],
])(`offers %s only where it means something`, (label, on, never) => {
    expect(menu(on)).toContain(label);
    expect(never.filter((over) => menu(over).includes(label))).toEqual([]);
});

it(`never offers to delete, rename or cut a folder the sandbox keeps in place, alone or in a selection, and says why`, () => {
    const state: WorkspaceTreeEntry = { name: STATE_DIR, path: STATE_DIR, type: `dir`, children: [] };
    expect(menu({ target: state, kept: true })).toEqual([
        `Copy`,
        `—`,
        `New File`,
        `New Folder`,
        `Open Terminal`,
        `—`,
        `Download as ZIP`,
        `—`,
        `Kept in place by the sandbox`,
    ]);
    expect(menu({ kept: true, multi: true, count: 2 })).toEqual([`Copy`, `—`, `Download 2 items as ZIP`, `—`, `Kept in place by the sandbox`]);
});

it(`keeps a reader, an archive's contents and a private entry to what each may do, and says why`, () => {
    const own = { lead: [{ label: `Open management panel` }] };
    expect(menu({ canEdit: false, ...own })).toEqual([`Open management panel`, `—`, `Download`, `—`, READER]);
    expect(menu({ canEdit: false, target: undefined })).toEqual([READER]);
    // In a tab of a browser's there is nobody to ask for more.
    expect(menu({ canEdit: false, plain: true })).toEqual([`Download`]);
    expect(menu({ canEdit: false, plain: true, target: undefined })).toEqual([]);
    expect(menu({ archived: true, target: dir, ...own })).toEqual([`Copy`, `Download as ZIP`, `—`, ARCHIVE]);
    // Nothing lands in an archive, so its background has no create to offer.
    expect(menu({ archived: true, target: undefined, clipboardFull: true })).toEqual([ARCHIVE]);
    expect(menu({ locked: true })).toEqual([`Kept private by the sandbox`]);
});

// What the desktop app's sidecar answers for a folder on this computer: its reads, and none of the verbs' routes.
it(`leaves out every verb whose route the backend does not serve, and none for a daemon that serves the whole contract`, () => {
    const FOLDER: ReadonlySet<string> = new Set([`workspace.tree`, `workspace.children`, `workspace.file`, `system.events`, `POST /workspace/upload`]);
    const serves = (route: string): boolean => FOLDER.has(route);
    expect(menu({ target: zip, serves })).toEqual([`Download`]);
    expect(menu({ target: dir, barren: true, serves })).toEqual([`New File`, `Keep folder`]);
    expect(menu({ multi: true, count: 2, serves })).toEqual([]);
    expect(menu({ canEdit: false, target: dir, serves })).toEqual([READER]);
    expect(menu({ archived: true, serves })).toEqual([`Download`, `—`, ARCHIVE]);

    // The routes the menu gates on are this build's own names, or a daemon level with it would lose the rows.
    const daemon: ReadonlySet<string> = new Set(SANDBOX_ROUTE_NAMES);
    for (const target of [zip, dir]) {
        expect(menu({ target, serves: (route) => daemon.has(route) })).toEqual(menu({ target }));
    }
});

// A folder on this computer (the desktop app's local window) is handed no terminal, no unpacking and no download.
it(`leaves out every verb whose seam the surface was not handed, whatever the backend serves`, () => {
    const local: EntryVerbs = { ...verbs(), extract: undefined, openTerminal: undefined, download: undefined };
    expect(menu({ target: zip, verbs: local })).toEqual([`Cut`, `Copy`, `Rename`, `Delete`]);
    expect(menu({ target: dir, verbs: local })).toEqual([`Cut`, `Copy`, `Rename`, `Delete`, `—`, `New File`, `New Folder`]);
});
