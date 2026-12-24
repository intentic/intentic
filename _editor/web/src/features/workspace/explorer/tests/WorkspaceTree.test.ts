// jsdom: the subject is what the explorer renders after a reload (open folders restored, revealed
// file), not just composable state.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type App, createApp, h, nextTick, ref, type Ref, unref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { ACTIVE_KEY, activeSandboxId } from "../../../../app/storage/activeSandbox";
import { useEntryDrag } from "../transfer/useEntryDrag";
import * as actualSandboxClient from "../../../../client/sandbox/sandboxClient";
import * as actualSandboxRpc from "../../../../client/sandbox/sandboxRpc";
import type { ProcedureName } from "../../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

// jsdom implements no scrollIntoView; spied rather than stubbed so calls can be inspected.
const scrolled: string[] = [];
globalThis.Element.prototype.scrollIntoView = function scrollIntoView(this: Element): void {
    scrolled.push(this.textContent?.trim() ?? ``);
};

// The tree windows its rows, and jsdom lays nothing out, so a real scrollport reports clientHeight 0 and only the
// overscan would be built. Stubbing one viewport of pixels is what makes these fixtures render in full.
const VIEWPORT = 600;
Object.defineProperty(globalThis.HTMLElement.prototype, `clientHeight`, { configurable: true, get: () => VIEWPORT });

const SANDBOX = `sb1`;
localStorage.setItem(ACTIVE_KEY, SANDBOX);
// Written to the ref as well: it is read out of storage once, as its module is evaluated, which every
// static import below has already done by the time this line runs.
activeSandboxId.value = SANDBOX;

// Records calls instead of hitting the network (no sandbox is registered in tests): a typed call by its procedure and
// input, a raw one (the uploads) by its path. Every call answers ok unless a test parks it (`hold`) or refuses it
// (`refuse`, a procedure or a path prefix). Parking is what lets a test read the tree in the gap the daemon's answer
// used to fill — the gap this surface exists to cover.
type DaemonCall = { readonly procedure: ProcedureName; readonly input: unknown } | { readonly path: string };
const daemon = {
    calls: [] as DaemonCall[],
    hold: undefined as undefined | Promise<void>,
    release: undefined as undefined | (() => void),
    refuse: undefined as undefined | string,
};
// One exchange: recorded as it leaves, then parked or refused as the test says, else answered.
const exchange = async <T>(call: DaemonCall, answer: T): Promise<T> => {
    daemon.calls.push(call);
    if (daemon.hold !== undefined) {
        await daemon.hold;
    }
    if (daemon.refuse !== undefined && (`procedure` in call ? call.procedure : call.path).startsWith(daemon.refuse)) {
        throw new Error(`the daemon refused that`);
    }
    return answer;
};
const OK = { ok: true } as const;
// Snapshotted before the mock replaces the module: a namespace is a live binding, so spreading it afterwards would
// spread the stand-in. The factory is synchronous, since awaiting in one that replaces a loaded module never returns.
const realSandboxClient = { ...actualSandboxClient };
jest.doMock("../../../../client/sandbox/sandboxClient", () => {
    return {
        ...realSandboxClient,
        sandboxJson: (path: string): Promise<unknown> => exchange({ path }, OK),
    };
});
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock("../../../../client/sandbox/sandboxRpc", () => {
    return {
        ...realSandboxRpc,
        sandboxRpc: fakeSandboxRpc({
            workspace: {
                move: (input) => exchange({ procedure: `workspace.move`, input }, OK),
                // A delete answers a trash id naming the path, so a restore can answer where it came back.
                delete: (input) => exchange({ procedure: `workspace.delete`, input }, { ...OK, trashed: `t:${input.path}` }),
                restore: (input) => exchange({ procedure: `workspace.restore`, input }, { path: input.trashed.slice(2) }),
                mkdir: (input) => exchange({ procedure: `workspace.mkdir`, input }, OK),
                file: (input) => exchange({ procedure: `workspace.file`, input }, { present: false as const, path: input.path }),
            },
        }),
    };
});

// What reached the daemon: every path the raw client was asked for, and every input one procedure was sent, in order.
const paths = (): string[] => daemon.calls.flatMap((call) => (`path` in call ? [call.path] : []));
const inputsTo = (procedure: ProcedureName): unknown[] =>
    daemon.calls.flatMap((call) => (`procedure` in call && call.procedure === procedure ? [call.input] : []));

const { default: WorkspaceTree } = await import("../WorkspaceTree.vue");
const { noteArriving, reconcileProvisional } = await import("../../../../models/workspace/files/provisionalEntries");
const { queryClient } = await import("../../../../lib/queryPersistence");
const { useLayout } = await import("../../../../workbench/window/useLayout");
const { useNotifications } = await import("../../../../workbench/notifications/notifications");
const { useWorkspaceTabs } = await import("../../../../models/workspace/tabs/useWorkspaceTabs");

const layout = useLayout();

const dir = (path: string, children: WorkspaceTreeEntry[]): WorkspaceTreeEntry => ({
    name: path.slice(path.lastIndexOf(`/`) + 1),
    path,
    type: `dir`,
    children,
});
const file = (path: string): WorkspaceTreeEntry => ({ name: path.slice(path.lastIndexOf(`/`) + 1), path, type: `file` });

// Deep enough that a collapsed root hides the interesting file two levels down.
const TREE: WorkspaceTreeEntry[] = [dir(`src`, [dir(`src/api`, [file(`src/api/routes.ts`)]), file(`src/main.ts`)]), file(`README.md`)];
// A root junk dir (listed, never descended) and a gitignored file beside its source, both marked ignored; and a spec.
const FILTERED_TREE: WorkspaceTreeEntry[] = [
    dir(`src`, [file(`src/main.ts`), file(`src/main.test.ts`), { ...file(`src/main.js`), ignored: true }]),
    { name: `dist`, path: `dist`, type: `dir`, ignored: true },
];

let app: App | undefined;

// Rebuilds the module-level open-folder set from storage, as a page load or sandbox switch would.
const restoreFrom = (expanded: readonly string[]): void => {
    sessionStorage.setItem(`intentic.workspaceTree.${SANDBOX}`, JSON.stringify(expanded));
    resetSandboxScope();
};

const mount = async (props: {
    tree: WorkspaceTreeEntry[] | Ref<WorkspaceTreeEntry[]>;
    // The folder `tree` is the contents of: "" for the whole workspace, a project's dir when one is open.
    rootDir?: string;
    // Every folder holding only empty folders (daemon's `barren`); separate from tree, which has an entry budget.
    barren?: readonly string[];
    selectedPath?: string;
    // No tree has arrived yet: the host's own `isLoading` (useWorkspaceTree).
    loading?: boolean;
    onOpenFile?: (path: string, mode: OpenMode) => void;
}): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(WorkspaceTree, { ...props, tree: unref(props.tree) }) });
    // Registered app-wide by installUi in the real page.
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    // The delete confirm and the row menu are PrimeVue overlays; without its config they throw on first paint.
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await nextTick();
    await nextTick();
    return el;
};

// The rows, by the path each one names.
const rows = (el: HTMLElement): string[] => [...el.querySelectorAll(`[role="treeitem"]`)].map((row) => row.textContent?.trim() ?? ``);

const rowNamed = (el: HTMLElement, name: string): HTMLElement =>
    [...el.querySelectorAll<HTMLElement>(`[role="treeitem"]`)].find((row) => row.textContent?.trim() === name)!;
const clickRow = async (el: HTMLElement, name: string, init: MouseEventInit = {}): Promise<void> => {
    rowNamed(el, name).dispatchEvent(new MouseEvent(`click`, { bubbles: true, ...init }));
    await nextTick();
};
const press = async (target: HTMLElement, key: string): Promise<void> => {
    target.dispatchEvent(new KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true }));
    await nextTick();
    await nextTick();
};
// Right-clicks an element and runs the menu row with this label; the menu teleports to the document, and its command
// sits on the row's link, not on the list item.
const runVerb = async (target: Element, label: string): Promise<void> => {
    target.dispatchEvent(new MouseEvent(`contextmenu`, { bubbles: true, cancelable: true }));
    await nextTick();
    await nextTick();
    const verb = [...document.querySelectorAll(`a`)].find((link) => link.textContent?.includes(label));
    verb?.dispatchEvent(new MouseEvent(`click`, { bubbles: true, cancelable: true }));
    await nextTick();
};
const treeOf = (el: HTMLElement): HTMLElement => el.querySelector<HTMLElement>(`[role="tree"]`)!;
// Types into the open inline field and commits it.
const typeName = async (el: HTMLElement, name: string): Promise<void> => {
    const input = el.querySelector(`input`)!;
    input.value = name;
    input.dispatchEvent(new Event(`input`));
    await press(input, `Enter`);
};
// Rows move by pointer (useEntryDrag): a press, travel past the threshold, a release. jsdom lays nothing out, so the
// element the drag ends over is named outright.
const dragOnto = (source: HTMLElement, target: HTMLElement | null): void => {
    document.elementFromPoint = () => target;
    source.dispatchEvent(new MouseEvent(`pointerdown`, { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    window.dispatchEvent(new MouseEvent(`pointermove`, { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
    window.dispatchEvent(new MouseEvent(`pointerup`, { bubbles: true, clientX: 60, clientY: 60 }));
};
// Past every microtask a write chains.
const drain = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    scrolled.length = 0;
    daemon.calls.length = 0;
    daemon.refuse = undefined;
    sessionStorage.clear();
    restoreFrom([]);
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    useNotifications().dismissReceipt();
    resetSandboxScope();
    // useLayout is a module singleton: reset both filters after each test.
    if (layout.showIgnored.value) {
        layout.toggleShowIgnored();
    }
    if (layout.hideTests.value) {
        layout.toggleHideTests();
    }
});

describe(`the explorer after a reload`, () => {
    it(`opens the folders the last visit left open, and digs out the open file and brings its row on screen`, async () => {
        restoreFrom([`src`]);
        expect(rows(await mount({ tree: TREE }))).toEqual([`src`, `api`, `main.ts`, `README.md`]);
        app?.unmount();
        restoreFrom([]);

        const el = await mount({ tree: TREE, selectedPath: `src/api/routes.ts` });

        expect(rows(el)).toEqual([`src`, `api`, `routes.ts`, `main.ts`, `README.md`]);
        expect(scrolled).toEqual([`routes.ts`]);
    });

    it(`keeps collapse all when leaving and returning to the explorer`, async () => {
        const props = { tree: TREE, selectedPath: `src/api/routes.ts` };
        await runVerb(treeOf(await mount(props)), `Collapse Folders`);
        expect(sessionStorage.getItem(`intentic.workspaceTree.${SANDBOX}`)).toBe(`[]`);
        app?.unmount();

        expect(rows(await mount(props))).toEqual([`src`, `README.md`]);
        expect(scrolled).toEqual([`routes.ts`]);
    });

    it(`leaves a folder the user collapsed closed when the tree refetches`, async () => {
        const tree = ref(TREE);
        const el = await mount({ tree, selectedPath: `src/api/routes.ts` });
        await clickRow(el, `src`);
        expect(rows(el)).toEqual([`src`, `README.md`]);

        tree.value = [...TREE]; // the watcher's refetch: same content, new identity
        await nextTick();
        await nextTick();

        expect(rows(el)).toEqual([`src`, `README.md`]);
    });

    // A sandbox still waking sends no tree for as long as that takes, and the explorer called a full workspace empty.
    it(`calls the workspace empty only once an empty tree has arrived`, async () => {
        expect((await mount({ tree: [], loading: true })).textContent).not.toContain(`Empty workspace.`);
        app?.unmount();
        expect((await mount({ tree: [] })).textContent).toContain(`Empty workspace.`);
    });
});

it(`follows the toolbar's switches at every level`, async () => {
    restoreFrom([`src`]);
    const el = await mount({ tree: FILTERED_TREE });
    expect(rows(el)).toEqual([`src`, `main.ts`, `main.test.ts`]);

    layout.toggleShowIgnored();
    layout.toggleHideTests();
    await nextTick();
    expect(rows(el)).toEqual([`src`, `main.ts`, `main.js`, `dist`]);
});

// A drag released where no row fires a click (over the editor, off the window, a gesture the OS took) leaves that click
// claimed but unspent. A locked row carries nothing, so its press has to end the claim anyway, or its first press does nothing.
it(`opens a locked folder's explanation on the first press, even after a drag elsewhere left its click unspent`, async () => {
    restoreFrom([`.intentic`]);
    const opened: string[] = [];
    const LOCKED_TREE = [dir(`.intentic`, [{ name: `auth`, path: `.intentic/secrets/auth`, type: `dir` }]), file(`README.md`)];
    const el = await mount({ tree: LOCKED_TREE, onOpenFile: (path) => opened.push(path) });
    dragOnto(rowNamed(el, `README.md`), null);
    expect(useEntryDrag().dragging.value, `the drag ran and ended over nothing`).toBe(false);

    rowNamed(el, `auth`).dispatchEvent(new MouseEvent(`pointerdown`, { bubbles: true, button: 0, clientX: 10, clientY: 30 }));
    await clickRow(el, `auth`);

    expect(opened).toEqual([`.intentic/secrets/auth`]);
    expect(rows(el)).toEqual([`.intentic`, `auth`, `README.md`]);
});

// The browser fires click before dblclick: both arrive, and the second is what keeps the tab.
it(`opens a clicked or entered file as a peek, and keeps a double-clicked one`, async () => {
    restoreFrom([`src`]);
    const opened: [string, OpenMode][] = [];
    const el = await mount({ tree: TREE, onOpenFile: (path, mode) => opened.push([path, mode]) });
    await clickRow(el, `main.ts`);
    await press(rowNamed(el, `main.ts`), `Enter`);
    rowNamed(el, `main.ts`).dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));

    expect(opened).toEqual([
        [`src/main.ts`, `preview`],
        [`src/main.ts`, `preview`],
        [`src/main.ts`, `keep`],
    ]);
});

// Nothing shows until the settle window passes; a barren chain then reads as one named row that deletes without
// confirming and undoes cleanly. Timers are faked: the window is the behavior under test.
describe(`empty folders (barren branches)`, () => {
    // One barren branch at the root, nested three deep, and one under a folder with real content.
    const BARREN_TREE: WorkspaceTreeEntry[] = [
        dir(`web`, [dir(`web/demo`, [dir(`web/demo/assets`, [])])]),
        dir(`src`, [file(`src/main.ts`), dir(`src/old`, [])]),
        file(`README.md`),
    ];
    const props = { tree: BARREN_TREE, barren: [`web`, `web/demo`, `web/demo/assets`, `src/old`] };
    const button = (el: HTMLElement, label: string): HTMLElement =>
        [...el.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.trim().startsWith(label))!;
    const mountSettled = async (): Promise<HTMLElement> => {
        const el = await mount(props);
        expect(rows(el)).toEqual([`web`, `src`, `README.md`]);
        await advanceTimersByTimeAsync(10_100);
        await nextTick();
        expect(rows(el)).toEqual([`web / demo / assets`, `src`, `README.md`]);
        return el;
    };

    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    it(`opens the way down to a named folder and selects it`, async () => {
        const el = await mountSettled();
        button(el, `2 empty folders`).click();
        await nextTick();

        button(el, `old`).click();
        await nextTick();
        await nextTick();

        expect(rows(el)).toEqual([`web / demo / assets`, `src`, `main.ts`, `old`, `README.md`]);
        expect(rowNamed(el, `old`).getAttribute(`aria-selected`)).toBe(`true`);
        expect(scrolled).toContain(`old`);
    });

    it(`sweeps them all without a dialog, and Undo brings each branch back out of the trash in one piece`, async () => {
        const el = await mountSettled();
        button(el, `Clean up`).click();
        await advanceTimersByTimeAsync(1);

        expect(document.querySelector(`[role="dialog"]`)).toBeNull();
        expect(inputsTo(`workspace.delete`)).toEqual([
            { path: `web`, view: {} },
            { path: `src/old`, view: {} },
        ]);
        await useNotifications().receipt.value?.actions?.[0]?.run();
        expect(inputsTo(`workspace.restore`)).toEqual([
            { trashed: `t:web`, view: {} },
            { trashed: `t:src/old`, view: {} },
        ]);
    });
});

// A release that ended a drag is not a click: the row it started on must not open from it.
it(`puts what was dropped on a file into the folder that holds that file, and opens nothing`, async () => {
    restoreFrom([`src`, `src/api`]);
    const opened: string[] = [];
    const el = await mount({ tree: TREE, onOpenFile: (path) => opened.push(path) });
    const source = rowNamed(el, `README.md`);

    dragOnto(source, rowNamed(el, `routes.ts`));
    source.click();
    await drain();

    expect(inputsTo(`workspace.move`)).toEqual([{ from: `README.md`, to: `src/api/README.md`, view: {} }]);
    expect(opened).toEqual([]);
});

// A drop or paste puts bytes on the daemon seconds before its next walk lists them. Until then the row is a placeholder,
// so what was just put into a folder is never missing from it.
describe(`files still arriving`, () => {
    it(`draws a file where its real row will sit, neither opening nor dragging it, and gives way to the real entry`, async () => {
        restoreFrom([`src`]);
        noteArriving(`src/notes.md`, { kind: `upload`, size: 12 });
        const opened: string[] = [];
        const el = await mount({ tree: TREE, onOpenFile: (path) => opened.push(path) });
        expect(rows(el)).toEqual([`src`, `api`, `main.ts`, `notes.md`, `README.md`]);

        dragOnto(rowNamed(el, `notes.md`), rowNamed(el, `README.md`));
        await clickRow(el, `notes.md`);
        await drain();
        expect([opened, inputsTo(`workspace.move`)]).toEqual([[], []]);

        reconcileProvisional(() => true);
        await nextTick();
        expect(rows(el)).toEqual([`src`, `api`, `main.ts`, `README.md`]);
    });

    it(`stands up the folders of a dropped folder, and opens into them`, async () => {
        noteArriving(`photos/trip/one.jpg`, { kind: `upload`, size: 3 });
        const el = await mount({ tree: TREE });
        await clickRow(el, `photos`);

        expect(rows(el)).toEqual([`photos`, `trip`, `src`, `README.md`]);
    });
});

/* The explorer is the file system as far as the person using it is concerned, so a gesture has to land in the frame it
   was made in. The daemon's agreement is a fresh walk of /work costing hundreds of milliseconds; every test here parks
   that answer and reads the tree in the gap, which is where a rename used to snap back to the old name and a deleted
   row used to sit there looking undeleted. */
describe(`a file gesture before the daemon has answered`, () => {
    const answer = async (): Promise<void> => {
        daemon.release?.();
        daemon.hold = undefined;
        await drain();
    };

    beforeEach(() => {
        restoreFrom([`src`]);
        daemon.hold = new Promise<void>((resolve) => {
            daemon.release = resolve;
        });
    });
    afterEach(answer);

    // A tab left at a name the daemon refused would read a file that isn't there and close itself.
    it(`carries the row and its open tab to the new name, and brings both back when the rename is refused`, async () => {
        const { openFile, strip } = useWorkspaceTabs();
        const tabs = (): string[] => strip.value.main.tabs.map((tab) => tab.id);
        openFile(`src/main.ts`);
        const el = await mount({ tree: TREE });
        daemon.refuse = `workspace.move`;

        await clickRow(el, `main.ts`);
        await press(rowNamed(el, `main.ts`), `F2`);
        await typeName(el, `entry.ts`);
        expect([rows(el), tabs()]).toEqual([[`src`, `api`, `entry.ts`, `README.md`], [`src/entry.ts`]]);
        expect(inputsTo(`workspace.move`)).toEqual([{ from: `src/main.ts`, to: `src/entry.ts`, view: {} }]);

        await answer();
        expect([rows(el), tabs()]).toEqual([[`src`, `api`, `main.ts`, `README.md`], [`src/main.ts`]]);
    });

    it(`deletes a selection on the Delete key without a dialog, all at once, and the receipt's Undo brings it back once`, async () => {
        const el = await mount({ tree: TREE });
        await clickRow(el, `main.ts`);
        await clickRow(el, `README.md`, { ctrlKey: true });
        await press(rowNamed(el, `README.md`), `Delete`);

        // Both rows gone, and both deletes in flight while the first answer is still parked.
        expect([rows(el), document.querySelector(`[role="dialog"]`)]).toEqual([[`src`, `api`], null]);
        expect(inputsTo(`workspace.delete`)).toEqual([
            { path: `src/main.ts`, view: {} },
            { path: `README.md`, view: {} },
        ]);

        await answer();
        const undo = useNotifications().receipt.value?.actions?.[0];
        await undo?.run();
        await undo?.run();
        expect(inputsTo(`workspace.restore`)).toEqual([
            { trashed: `t:src/main.ts`, view: {} },
            { trashed: `t:README.md`, view: {} },
        ]);
    });

    /* With a project open the tree is rooted at it (WorkspaceDesktop passes `workspaceDir` as `rootDir`), and the
       project's own folder draws no row. Every gesture with no row under it has to resolve to that folder, not to /work:
       a New File aimed at the workspace root while the chip says "app" writes into somebody else's project. */
    it(`creates a file and a folder from the background in the open project, and stands their rows up there`, async () => {
        const el = await mount({ tree: [file(`app/README.md`)], rootDir: `app` });

        await runVerb(treeOf(el), `New File`);
        await typeName(el, `notes.md`);
        await runVerb(treeOf(el), `New Folder`);
        await typeName(el, `drafts`);

        expect(paths()).toEqual([`/workspace/upload?path=${encodeURIComponent(`app/notes.md`)}`]);
        expect(inputsTo(`workspace.mkdir`)).toEqual([{ path: `app/drafts`, view: {} }]);
        expect(rows(el)).toEqual([`drafts`, `notes.md`, `README.md`]);
    });
});

it(`walks the rows with the arrow keys, selecting and focusing each, and climbs back out of a folder`, async () => {
    restoreFrom([`src`]);
    const el = await mount({ tree: TREE });
    const selected = (): (string | undefined)[] => [
        ...[...el.querySelectorAll(`[aria-selected="true"]`)].map((row) => row.textContent?.trim()),
        document.activeElement?.textContent?.trim(),
    ];
    await clickRow(el, `README.md`);

    await press(rowNamed(el, `README.md`), `ArrowUp`);
    expect(selected()).toEqual([`main.ts`, `main.ts`]);
    await press(rowNamed(el, `main.ts`), `ArrowLeft`);
    expect(selected()).toEqual([`src`, `src`]);
});

it(`takes the focus on a press below the rows, and copies the selection as text from there`, async () => {
    restoreFrom([`src`]);
    const el = await mount({ tree: TREE });
    await clickRow(el, `main.ts`);

    treeOf(el).dispatchEvent(new MouseEvent(`mousedown`, { bubbles: true }));
    const written: string[] = [];
    const copy = new Event(`copy`, { bubbles: true, cancelable: true });
    Object.defineProperty(copy, `clipboardData`, { value: { setData: (format: string, text: string) => written.push(`${format}: ${text}`) } });
    treeOf(el).dispatchEvent(copy);
    expect([document.activeElement === treeOf(el), written, copy.defaultPrevented]).toEqual([true, [`text/plain: src/main.ts`], true]);
});
