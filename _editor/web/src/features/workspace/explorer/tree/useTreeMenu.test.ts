import { STATE_DIR } from "@intentic/constants";
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import type { MenuItem } from "primevue/menuitem";
import { setDaemonRoutes } from "../../../../client/sandbox/useDaemonRoutes";
import { dir, file, type SurfaceOptions, treeSurface } from "../../../../testing/treeSurface";
import type { RowAction } from "../rowActions";

// Pins the right-click menu: where each verb acts, what a multi-selection counts, and what a guarded target keeps.

const SRC = dir(`app/src`, [file(`app/src/main.ts`)]);
const MAIN = file(`app/src/main.ts`);
const ZIP: WorkspaceTreeEntry = { ...file(`app/assets.zip`), children: [file(`app/assets.zip/logo.png`)] };
const WEB = dir(`app/web`, []);
const SECRET = file(`${STATE_DIR}/config/capabilities.json`);

const menuOver = (options: SurfaceOptions = {}) => {
    const done: string[] = [];
    const docs: RowAction = { id: `docs`, icon: `book`, tooltip: `What src is`, standing: true, run: jest.fn(() => done.push(`docs`)) };
    const surface = treeSurface([SRC, ZIP, WEB], {
        rootDir: `app`,
        barren: [`app/web`],
        rowActions: (at) => (at === `app/src` ? [docs] : []),
        ...options,
    });
    const show = jest.fn((event: Event) => event.type);
    surface.menu.menu.value = { show };
    // Opens the menu on `target` (the background when undefined) and presses each labelled row in turn.
    const press = (target: WorkspaceTreeEntry | undefined, ...labels: string[]): void => {
        surface.menu.openMenu(new MouseEvent(`contextmenu`), target);
        for (const label of labels) {
            const item = surface.menu.menuItems.value.find((row) => row.label === label);
            item?.command?.({ originalEvent: new Event(`click`), item });
        }
    };
    return { ...surface, done, show, press };
};
const labels = (items: readonly MenuItem[]): string[] => items.map((item) => (item.separator === true ? `—` : String(item.label)));
const drain = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    Object.defineProperty(navigator, `clipboard`, { configurable: true, value: { writeText: () => Promise.resolve() } });
});

describe(`where the verbs act`, () => {
    it(`creates and pastes in a folder itself, beside a file, and in the surface's own root from the background`, async () => {
        const { inline, store, press } = menuOver();
        store.clipboard.value = { mode: `copy`, paths: [`README.md`] };
        const opened = (target: WorkspaceTreeEntry | undefined, label: string) => {
            press(target, label);
            return inline.edit.value;
        };

        expect([opened(SRC, `New File`), opened(MAIN, `New Folder`), opened(undefined, `New File`)]).toEqual([
            { kind: `creating`, dir: `app/src`, type: `file` },
            { kind: `creating`, dir: `app/src`, type: `dir` },
            { kind: `creating`, dir: `app`, type: `file` },
        ]);
        press(SRC, `Paste`);
        press(MAIN, `Paste`);
        press(undefined, `Paste`);
        await drain();
        expect(store.copyEntries.mock.calls.map(([pairs]) => pairs[0]?.to)).toEqual([`app/src/README.md`, `app/src/README.md`, `app/README.md`]);
    });

    it(`renames, extracts and keeps the right-clicked entry, and cuts, copies and deletes through the selection`, async () => {
        const { inline, store, press } = menuOver();

        press(ZIP, `Extract`, `Rename`);
        expect(inline.edit.value).toEqual({ kind: `renaming`, path: `app/assets.zip` });
        press(WEB, `Keep folder`, `Cut`);
        expect(store.clipboard.value).toEqual({ mode: `cut`, paths: [`app/web`] });
        press(WEB, `Copy`, `Delete`);
        await drain();
        expect([store.extractEntry.mock.calls, store.createFile.mock.calls, store.clipboard.value, store.removeEntries.mock.calls]).toEqual([
            [[`app/assets.zip`]],
            [[`app/web/.gitkeep`]],
            { mode: `copy`, paths: [`app/web`] },
            [[[`app/web`]]],
        ]);
    });
});

describe(`copying paths`, () => {
    it(`puts the entry's path, or the selection's one per line, on the clipboard and says so`, async () => {
        const written: string[] = [];
        const clipboard = { writeText: jest.fn(async (text: string) => void written.push(text)) };
        Object.defineProperty(globalThis.navigator, `clipboard`, { configurable: true, value: clipboard });
        const { say, press, select } = menuOver();
        press(MAIN, `Copy Path`);
        select(`app/src/main.ts`, `app/web`);
        press(MAIN, `Copy 2 Paths`);
        await drain();
        expect([written, say.mock.calls.map(([message]) => message)]).toEqual([
            [`app/src/main.ts`, `app/src/main.ts\napp/web`],
            [`Path copied`, `2 paths copied`],
        ]);
    });
});

describe(`downloading`, () => {
    it(`hands one file over as itself, and a folder or a selection as one ZIP, the private entries left out`, async () => {
        const { download, say, press, select } = menuOver();
        press(MAIN, `Download`);
        press(SRC, `Download as ZIP`);
        select(`app/src/main.ts`, SECRET.path, `app/web`);
        press(MAIN, `Download 2 items as ZIP`);
        await drain();
        expect(download.mock.calls.map(([targets]) => targets)).toEqual([
            [{ path: `app/src/main.ts`, type: `file` }],
            [{ path: `app/src`, type: `dir` }],
            [
                { path: `app/src/main.ts`, type: `file` },
                { path: `app/web`, type: `dir` },
            ],
        ]);
        // Only an archive is announced: a single file shows up in the browser's downloads at once.
        expect(say.mock.calls.map(([message]) => message)).toEqual([`Downloading selection.zip`, `Downloading selection.zip`]);
    });
});

describe(`what the menu offers`, () => {
    it(`collapses the selection to an entry outside it, keeps a multi-selection it is part of, and counts what the verbs would touch`, () => {
        const { menu, selecting, show, press, select } = menuOver();
        select(`app/src/main.ts`, SECRET.path, `app/web`);

        press(MAIN);
        expect([[...selecting.selection.value], show.mock.calls.length]).toEqual([[`app/src/main.ts`, SECRET.path, `app/web`], 1]);
        expect(labels(menu.menuItems.value)).toEqual([
            `New File`,
            `New Folder`,
            `—`,
            `Delete 2 items`,
            `—`,
            `Cut 2 items`,
            `Copy 2 items`,
            `Duplicate 2 items`,
            `Copy 2 Paths`,
            `Download 2 items as ZIP`,
        ]);

        press(SRC);
        expect([...selecting.selection.value]).toEqual([`app/src`]);
    });

    it(`lists a folder's own actions as text rows that select it first, between the surface's own first and last rows`, () => {
        const top: MenuItem = { label: `Open` };
        const bottom: MenuItem = { label: `Collapse Folders` };
        const { menu, selecting, done, press } = menuOver({ frame: () => ({ head: [top], tail: [bottom] }) });

        press(SRC, `What src is`);
        expect([labels(menu.menuItems.value).slice(0, 5), labels(menu.menuItems.value).at(-1), done, [...selecting.selection.value]]).toEqual([
            [`Open`, `—`, `New File`, `New Folder`, `What src is`],
            `Collapse Folders`,
            [`docs`],
            [`app/src`],
        ]);
    });
});

// A writer changes files only inside the folders their edit areas name; a maintainer (no fence) everywhere; edit "none"
// nowhere. The menu offers a write verb exactly there, and the keys reach no further than the menu.
describe(`the member's edit fence`, () => {
    const DOCS = dir(`docs`, [file(`docs/a.md`)]);
    const A = file(`docs/a.md`);
    const B = file(`src/b.ts`);
    const fenced = (options: SurfaceOptions) => {
        const surface = treeSurface([DOCS, dir(`src`, [B])], options);
        surface.menu.menu.value = { show: jest.fn() };
        const open = (target: WorkspaceTreeEntry | undefined): string[] => {
            surface.menu.openMenu(new MouseEvent(`contextmenu`), target);
            return labels(surface.menu.menuItems.value);
        };
        return { ...surface, open };
    };
    const READ_ONLY = `You can read here. Changing files needs edit access.`;

    it(`offers a writer with edit ["docs"] Rename on docs/a.md and only reading on src/b.ts`, () => {
        const { open } = fenced({ editFence: [`docs`] });
        const inDocs = open(A);
        const inSrc = open(B);
        expect([inDocs.includes(`Rename`), inDocs.includes(`Delete`), inSrc.includes(`Rename`), inSrc.at(-1)]).toEqual([true, true, false, READ_ONLY]);
        expect(open(undefined)).toEqual([READ_ONLY]);
    });

    it(`keeps rename, delete, cut and paste by key to the same fence`, () => {
        const { inline, edits, deleting, transfer, store, select } = fenced({ editFence: [`docs`] });
        edits.beginRename(B.path);
        const onSrc = inline.edit.value.kind;
        select(B.path);
        deleting.requestDelete();
        const cut = transfer.stage(`cut`, `event`);
        store.clipboard.value = { mode: `copy`, paths: [A.path] };
        void transfer.paste(`src`);
        edits.beginRename(A.path);
        expect([onSrc, store.removeEntries.mock.calls, cut, store.copyEntries.mock.calls, inline.edit.value.kind]).toEqual([`idle`, [], [], [], `renaming`]);
    });
});

// The menu reads what the backend said it serves (its /events hello): a folder on this computer, through the desktop
// app's sidecar, serves the tree's reads and the upload route, and none of the verbs that move, copy, delete or unpack.
describe(`what the backend serves`, () => {
    const FOLDER = [`workspace.tree`, `workspace.children`, `workspace.file`, `system.events`, `GET /workspace/raw`, `POST /workspace/upload`];
    afterEach(() => resetSandboxScope());

    it(`hides the verbs a folder on this computer does not serve, and the same verbs reached by key do nothing`, () => {
        setDaemonRoutes(FOLDER, undefined, `folder`);
        const { menu, inline, edits, deleting, transfer, store, press, select } = menuOver();
        press(ZIP);
        expect(labels(menu.menuItems.value)).toEqual([`New File`, `—`, `Copy Path`, `Download`]);
        select(`app/src/main.ts`, `app/web`);
        // The same verbs reached without the menu (F2, Delete, Ctrl+X and Ctrl+C on the selection) open, stage and send nothing.
        edits.beginRename(`app/src/main.ts`);
        edits.beginCreate(`app/src`, `dir`);
        deleting.requestDelete();
        expect([inline.edit.value.kind, transfer.stage(`cut`, `event`), transfer.stage(`copy`, `event`), store.removeEntries.mock.calls]).toEqual([
            `idle`,
            [],
            [],
            [],
        ]);
    });
});
