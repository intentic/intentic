// The open-file dispatcher mounted for real: which surface a tab ends on, and what it hands that surface. jsdom, since
// what is asserted is what is on screen.
import "@intentic/testing/dom";
import type { ViewScope } from "../../../../app/workspaceScope";
import type { WorkspaceFile } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { type App, computed, createApp, defineComponent, h, nextTick, provide, ref, useSlots } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { formatBytes, MINIMUM_HOLD_MS, REVEAL_DELAY_MS } from "@intentic/ui";
import { BLOB_CONFIRM_BYTES } from "../../../../models/workspace/tree/fileType";
import { SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";

// The daemon's two reads, stood in for at the viewer's seams: a file's text window, and its bytes. Each text read says
// whose copy it asked for, since a surface may read another than the Workspace's. An answer may take its time (a
// promise), and a read the viewer cancels fails the way fetch fails it, with an AbortError.
let answer: (path: string) => WorkspaceFile | Promise<WorkspaceFile> = (path) => ({ present: false, path });
const reads: { path: string; agent: string | undefined }[] = [];
jest.doMock("../../../../models/workspace/files/fileWindow", () => ({
    FILE_WINDOW_BYTES: 4 * 1024 * 1024,
    readFileWindow: (path: string, opts?: { signal?: AbortSignal; scope?: { agent: string | undefined } }) => {
        reads.push({ path, agent: opts?.scope?.agent });
        return new Promise<WorkspaceFile>((resolve, reject) => {
            opts?.signal?.addEventListener(`abort`, () => reject(new DOMException(`The read was cancelled.`, `AbortError`)), { once: true });
            Promise.resolve(answer(path)).then(resolve, reject);
        });
    },
}));
// A viewer's first read of the whole file: its bytes at once, unless a test has it arrive slowly (saying how far along
// it is) or be refused.
let bytesAnswer: (onProgress: (loaded: number) => void) => Promise<Blob> = () => Promise.resolve(new Blob([`bytes`]));
// The rest of the client stays real: the viewer's imports reach sandboxJson too.
const sandboxClient = { ...(await import("../../../../client/sandbox/sandboxClient")) };
jest.doMock("../../../../client/sandbox/sandboxClient", () => ({
    ...sandboxClient,
    sandboxBlob: (path: string) => Promise.resolve(new Blob([`bytes of ${path}`])),
    sandboxBlobProgress: (_path: string, onProgress: (loaded: number) => void) => bytesAnswer(onProgress),
    // Imported on the way in (sandboxRaw, useDirectoryUi); no daemon answers here, so a read never settles.
    sandboxJson: () => new Promise(() => undefined),
}));
// The tree's write half and the member's edit fence: the owner's (everywhere) unless a test narrows it, nothing written.
const saveText = jest.fn(async (_path: string, _text: string, _baseHash?: string, _view?: ViewScope) => {});
let saveSurface: ((value: string) => void) | undefined;
let writable = (path: string): boolean => path.length >= 0;
jest.doMock("../../../../models/workspace/tree/useWorkspaceTree", () => ({
    useWorkspaceTree: () => ({
        saveText,
        run: (work: () => Promise<void>) => work(),
        canWriteAt: (path: string) => writable(path),
        entry: () => undefined,
    }),
}));
jest.doMock("../../health/scopeTitle", () => ({ useScopeTitle: () => computed(() => ``) }));
// Monaco and its grammars are the editor's own business: warmed here, never loaded.
jest.doMock("../../files/useMonaco", () => ({
    useMonaco: () => ({ ensureMonaco: () => new Promise(() => undefined), ensureLanguage: () => undefined }),
}));

// The text surfaces stand in as what they were handed, which is what this file decides.
const surface = (name: string) =>
    defineComponent({
        props: { editable: Boolean, path: String, code: String, source: String },
        emits: [`save`],
        setup: (props, { emit }) => {
            saveSurface = (value) => emit(`save`, value);
            return () => h(`section`, { class: name, "data-editable": String(props.editable), "data-path": props.path }, props.code ?? props.source);
        },
    });
jest.doMock("../CodeView.vue", () => ({ default: surface(`code-view`) }));
jest.doMock("../MarkdownViewer.vue", () => ({ default: surface(`markdown-view`) }));
jest.doMock("../DerivedTextView.vue", () => ({
    default: defineComponent({ props: { path: String }, setup: (props) => () => h(`aside`, { class: `derived-text` }, `text of ${props.path}`) }),
}));

const { default: FileViewer } = await import("../FileViewer.vue");
const { registerViewer } = await import("../../../../workbench/views/viewerRegistry");
const { externalDirtyPaths } = await import("../../files/externalDirty");
const { VIEW_SCOPE, workspaceAgent } = await import("../../../../app/workspaceScope");
const { useEditBuffers } = await import("../../../../models/workspace/files/useEditBuffers");
const { markWorkspaceChanged } = await import("../../../../models/workspace/changes/useWorkspaceLive");
const { signalConnection } = await import("../../../../client/sandbox/useSandbox");
const { extensionHostStarted, extensionsLoaded } = await import("../../../../workbench/views/extensionStatuses");

// The sandbox answering, as the connection driver says it: a frame on an open stream. Every test starts there; the ones
// about a sandbox that does not answer take it away.
const answering = (): void => signalConnection({ kind: `frame`, at: Date.now() });
const silent = (): void => signalConnection({ kind: `failed`, failure: { kind: `detached`, message: `asleep` }, at: Date.now() });
beforeEach(answering);

// Where a `path` viewer said its document's unsaved edits go, kept past the viewer the way ONLYOFFICE's kept editor
// keeps it; and how many times a viewer was set up, which is how often the tab drew it anew.
let reportUnsaved: ((dirty: boolean) => void) | undefined;
let setups = 0;

// An extension's viewer: says what it was handed, shows the host's text reading when there is one, and can say its
// editor holds unsaved work.
const FakeViewer = defineComponent({
    props: { path: String, blob: Blob, agent: String, readOnly: Boolean, unsaved: Function },
    emits: [`download`],
    setup: (props) => {
        setups += 1;
        const slots = useSlots();
        // SAFETY: FileViewer hands a `path` viewer `unsaved` as a report function (pathViewerProps), or nothing.
        reportUnsaved = props.unsaved as ((dirty: boolean) => void) | undefined;
        return () =>
            h(`article`, { class: `fake-viewer`, "data-read-only": String(props.readOnly), "data-blob": String(props.blob !== undefined) }, [
                `viewer of ${props.path}`,
                slots[`text`]?.(),
            ]);
    },
});

const disposables: { dispose: () => void }[] = [];
const register = (extensions: readonly string[], fetch: `blob` | `path`): void => {
    disposables.push(
        registerViewer({
            owner: `intentic.viewers`,
            id: `fake-${fetch}`,
            extensions,
            fetch,
            edit: fetch === `path`,
            component: async () => FakeViewer,
        }),
    );
};

let app: App | undefined;
// `readOnly` draws it as a look; `scope` is the copy a surface around it names (the side panel's), none for the Workspace's;
// `size` is the file's size as the tree knows it.
const mount = (path: string, options: { readOnly?: true; scope?: string; size?: number } = {}): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({
        setup: () => {
            if (options.scope !== undefined) {
                provide(VIEW_SCOPE, ref({ agent: options.scope }));
            }
            const meta = options.size === undefined ? undefined : { name: path, path, type: `file` as const, size: options.size };
            return () => h(FileViewer, { path, readOnly: options.readOnly, meta });
        },
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

// Reads and chunk loads resolve on the microtask queue; a macrotask turn and a render later, the surface is drawn.
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    await nextTick();
};
// A wait is drawn only once it has lasted past the reveal threshold (useLoadingReveal).
const pastReveal = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, REVEAL_DELAY_MS + 20));
    await nextTick();
};
// What a drawn wait is: text's outline (DiffSkeleton) or, for anything else, a spinner, each a status region.
const waitDrawn = (element: HTMLElement): boolean => element.querySelector(`[role="status"]`) !== null;

const text = (path: string, content: string, extra: { lossy?: true } = {}): WorkspaceFile => ({
    present: true,
    path,
    content,
    size: content.length,
    offset: 0,
    bytes: content.length,
    shared: true,
    ...extra,
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    while (disposables.length > 0) {
        disposables.pop()?.dispose();
    }
    window.__INTENTIC_LOCAL__ = undefined;
    extensionHostStarted.value = false;
    extensionsLoaded.value = false;
    workspaceAgent.value = undefined;
    reportUnsaved?.(false);
    reportUnsaved = undefined;
    setups = 0;
    reads.length = 0;
    saveText.mockClear();
    saveSurface = undefined;
    answer = (path) => ({ present: false, path });
    bytesAnswer = () => Promise.resolve(new Blob([`bytes`]));
    writable = (path) => path.length >= 0;
    document.body.innerHTML = ``;
});

// A 30 MB PDF said "This file is 31.5 MB, too large to preview here" (2026-11-25): nothing is refused for its size now.
describe(`a large file`, () => {
    const MB = 1024 * 1024;

    it(`opens in its viewer, the wait saying how much of it has arrived`, async () => {
        register([`pdf`], `blob`);
        let arrive: ((blob: Blob) => void) | undefined;
        bytesAnswer = (onProgress) => {
            onProgress(12 * MB);
            return new Promise((resolve) => (arrive = resolve));
        };
        const element = mount(`scan.pdf`, { size: 30 * MB });
        await settle();
        await pastReveal();
        expect(element.querySelector(`[role="status"]`)?.textContent).toContain(`${formatBytes(12 * MB)} of ${formatBytes(30 * MB)}`);

        arrive?.(new Blob([`bytes`]));
        await settle();
        expect(element.querySelector(`.fake-viewer`)?.getAttribute(`data-blob`)).toBe(`true`);
        expect(element.textContent).not.toContain(`too large`);
    });

    it(`past what a click should commit a tab to, opens on the reader's word`, async () => {
        register([`pdf`], `blob`);
        let read = false;
        bytesAnswer = () => {
            read = true;
            return Promise.resolve(new Blob([`bytes`]));
        };
        const element = mount(`atlas.pdf`, { size: BLOB_CONFIRM_BYTES + MB });
        await settle();
        expect(element.querySelector(`.fake-viewer`)).toBeNull();
        expect(read).toBe(false);
        expect(element.textContent).toContain(`This file is ${formatBytes(BLOB_CONFIRM_BYTES + MB)}.`);

        const openHere = [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Open here`));
        openHere?.click();
        await settle();
        expect(read).toBe(true);
        expect(element.querySelector(`.fake-viewer`)?.getAttribute(`data-blob`)).toBe(`true`);
    });

    // Its text where it has one, as for any file nothing can draw, and the download either way; never a failure in red.
    it(`falls back to its text where a server from before any size was served refuses it`, async () => {
        register([`pdf`], `blob`);
        bytesAnswer = () => Promise.reject(new SandboxHttpError(413, `file too large`));
        const element = mount(`scan.pdf`, { size: 30 * MB });
        await settle();
        expect(element.querySelector(`.derived-text`)?.textContent).toBe(`text of scan.pdf`);
        expect(element.textContent).not.toContain(`Could not load the file.`);
    });
});

describe(`a viewer that registers after the tab opened`, () => {
    it(`takes the tab over from the file's text, and hands it back when it goes`, async () => {
        const element = mount(`report.pdf`);
        await settle();
        // Nothing claims the format yet: its text is all there is to show.
        expect(element.querySelector(`.derived-text`)?.textContent).toBe(`text of report.pdf`);
        expect(element.querySelector(`.fake-viewer`)).toBeNull();

        register([`pdf`], `blob`);
        await settle();
        expect(element.querySelector(`.fake-viewer`)?.textContent).toContain(`viewer of report.pdf`);
        expect(element.querySelector(`.fake-viewer`)?.getAttribute(`data-blob`)).toBe(`true`);
        expect(element.querySelector(`.derived-text`)).toBeNull();

        disposables.pop()?.dispose();
        await settle();
        expect(element.querySelector(`.fake-viewer`)).toBeNull();
        expect(element.querySelector(`.derived-text`)?.textContent).toBe(`text of report.pdf`);
    });

    it(`replaces "Preview isn't available" where the file has no text to fall back on`, async () => {
        // A conversation's own copy is never shadowed, so there an unclaimed format is simply unsupported.
        workspaceAgent.value = `c-1`;
        const element = mount(`report.pdf`);
        await settle();
        expect(element.textContent).toContain(`Preview isn't available for this file type.`);

        register([`pdf`], `blob`);
        await settle();
        expect(element.querySelector(`.fake-viewer`)?.textContent).toContain(`viewer of report.pdf`);
        expect(element.textContent).not.toContain(`Preview isn't available`);
    });
});

// A recording opened on a fresh load went to its text and a Download button: the viewers extension hadn't activated yet.
describe(`a file opened while the extension host is still activating`, () => {
    it(`waits on a spinner, then opens in the viewer that registers, never deriving its text`, async () => {
        extensionHostStarted.value = true;
        const element = mount(`take.wav`);
        await settle();
        await pastReveal();
        expect(waitDrawn(element)).toBe(true);
        expect(element.querySelector(`.derived-text`)).toBeNull();

        register([`wav`], `blob`);
        extensionsLoaded.value = true;
        await settle();
        expect(element.querySelector(`.fake-viewer`)?.textContent).toContain(`viewer of take.wav`);
        expect(element.querySelector(`.derived-text`)).toBeNull();
    });

    it(`falls back to the file's text once the pass ends with no viewer for it`, async () => {
        extensionHostStarted.value = true;
        const element = mount(`bundle.zip`);
        await settle();
        expect(element.querySelector(`.derived-text`)).toBeNull();

        extensionsLoaded.value = true;
        await settle();
        expect(element.querySelector(`.derived-text`)?.textContent).toBe(`text of bundle.zip`);
    });
});

// A new file's tab opens before the watcher has reported the write that made it, so that change is heard while the tab
// is still on its first read: there is no text on screen yet to reconcile it against, and the read starts over.
describe(`a change heard while the tab first reads its file`, () => {
    afterEach(() => useEditBuffers().forget(`fresh.txt`));

    it(`ends on the file's text, not on a spinner that never stops`, async () => {
        let firstRead: (() => void) | undefined;
        answer = (path) => new Promise((resolve) => (firstRead = () => resolve(text(path, ``))));
        const element = mount(`fresh.txt`);
        await settle();
        await pastReveal();
        expect(waitDrawn(element)).toBe(true);

        answer = (path) => text(path, ``);
        markWorkspaceChanged([`fresh.txt`]);
        await settle();
        firstRead?.();
        await settle();
        // A wait once shown holds long enough to register before the text replaces it.
        await new Promise((resolve) => setTimeout(resolve, MINIMUM_HOLD_MS));
        await nextTick();
        expect(waitDrawn(element)).toBe(false);
        expect(element.querySelector(`.code-view`)?.getAttribute(`data-editable`)).toBe(`true`);
        expect(reads.map((read) => read.path)).toEqual([`fresh.txt`, `fresh.txt`]);
    });

    it(`reads a file whose first read failed again, and drops the failure`, async () => {
        answer = () => Promise.reject(new Error(`The sandbox didn't answer.`));
        const element = mount(`fresh.txt`);
        await settle();
        expect(element.textContent).toContain(`The sandbox didn't answer.`);

        answer = (path) => text(path, `hello`);
        markWorkspaceChanged([`fresh.txt`]);
        await settle();
        expect(element.textContent).not.toContain(`The sandbox didn't answer.`);
        expect(element.querySelector(`.code-view`)?.textContent).toBe(`hello`);
    });
});

// A read the file server could only decode with replacement characters: what is on screen is not the file's bytes, so
// a save would change the file. Shown, said so, and never offered for editing.
describe(`a file that isn't UTF-8`, () => {
    it(`opens read-only under a line saying why, with no Save`, async () => {
        answer = (path) => text(path, `caf� au lait`, { lossy: true });
        const element = mount(`menu.txt`);
        await settle();
        expect(element.querySelector(`.code-view`)?.getAttribute(`data-editable`)).toBe(`false`);
        expect(element.textContent).toContain(`This file isn't UTF-8 text, so it opens read-only here.`);
        expect(element.querySelector(`[aria-label="Save file"]`)).toBeNull();
    });

    it(`is edited as ever when it decoded cleanly`, async () => {
        answer = (path) => text(path, `café au lait`);
        const element = mount(`menu.txt`);
        await settle();
        expect(element.querySelector(`.code-view`)?.getAttribute(`data-editable`)).toBe(`true`);
        expect(element.textContent).not.toContain(`isn't UTF-8`);
        expect(element.querySelector(`[aria-label="Save file"]`)).not.toBeNull();
    });
});

// A writer changes files only inside their edit areas, and a link may lead anyone to a file outside what they may see.
describe(`the member's access`, () => {
    it(`opens a file outside the member's edit fence read-only, with no Save and the chip saying why`, async () => {
        writable = (path) => path.startsWith(`docs/`);
        answer = (path) => text(path, `export {};`);
        const element = mount(`src/b.ts`);
        await settle();
        expect(element.querySelector(`.code-view`)?.getAttribute(`data-editable`)).toBe(`false`);
        expect(element.querySelector(`[aria-label="Save file"]`)).toBeNull();
        expect(element.textContent).toContain(`Read-only`);
    });

    it(`edits a file inside it as ever`, async () => {
        writable = (path) => path.startsWith(`docs/`);
        answer = (path) => text(path, `# Notes`);
        const element = mount(`docs/a.txt`);
        await settle();
        expect(element.querySelector(`.code-view`)?.getAttribute(`data-editable`)).toBe(`true`);
    });

    it(`draws a file outside the member's areas as the folder not shared with them, not the daemon's sentence`, async () => {
        const sentence = `outside your access to this workspace, which holds docs`;
        answer = () => Promise.reject(new SandboxHttpError(403, sentence, { message: sentence, reason: `area` }));
        const element = mount(`finance/q3.txt`);
        await settle();
        expect(element.textContent).toContain(`This folder isn't shared with you`);
        expect(element.textContent).not.toContain(sentence);
    });

    it(`still says any other failure as it is`, async () => {
        answer = () => Promise.reject(new SandboxHttpError(500, `The disk is full.`, { message: `The disk is full.` }));
        const element = mount(`notes.txt`);
        await settle();
        expect(element.textContent).toContain(`The disk is full.`);
    });
});

// The side panel's peek: a look at a file beside the reader's section, which never edits, since the Workspace may hold
// the same path open with unsaved work in the one buffer a path has.
describe(`a look`, () => {
    it(`shows the file with no caret and no Save, and says where editing happens`, async () => {
        answer = (path) => text(path, `export const a = 1;`);
        const element = mount(`src/a.ts`, { readOnly: true });
        await settle();
        expect(element.querySelector(`.code-view`)?.getAttribute(`data-editable`)).toBe(`false`);
        expect(element.querySelector(`.code-view`)?.textContent).toBe(`export const a = 1;`);
        expect(element.querySelector(`[aria-label="Save file"]`)).toBeNull();
        expect(element.textContent).toContain(`Read-only`);
    });

    it(`writes no baseline and shows disk, even with unsaved work on the path elsewhere`, async () => {
        const edit = useEditBuffers();
        edit.setBaseline(`src/b.ts`, `old`);
        edit.setBuffer(`src/b.ts`, `mine, unsaved`);
        answer = (path) => text(path, `new on disk`);
        const element = mount(`src/b.ts`, { readOnly: true });
        await settle();
        expect(element.querySelector(`.code-view`)?.textContent).toBe(`new on disk`);
        expect(edit.baselineOf(`src/b.ts`)).toBe(`old`);
        expect(edit.bufferOf(`src/b.ts`)).toBe(`mine, unsaved`);
        edit.forget(`src/b.ts`);
    });

    it(`tells a viewer that edits through its own backend that it may not write`, async () => {
        register([`docx`], `path`);
        const element = mount(`brief.docx`, { readOnly: true });
        await settle();
        expect(element.querySelector(`.fake-viewer`)?.getAttribute(`data-read-only`)).toBe(`true`);
    });
});

// A surface naming a copy of its own reads that copy, and leaves the Workspace's scope where it was.
describe(`a copy named by the surface around the viewer`, () => {
    it(`reads the conversation's checkout it names, read-only, without switching the Workspace`, async () => {
        answer = (path) => text(path, `plan`);
        const element = mount(`docs/plan.md`, { scope: `c-9` });
        await settle();
        expect(reads).toEqual([{ path: `docs/plan.md`, agent: `c-9` }]);
        expect(element.querySelector(`.markdown-view`)?.getAttribute(`data-editable`)).toBe(`false`);
        expect(workspaceAgent.value).toBeUndefined();
    });

    it(`reads the Workspace's own scope when nothing names one`, async () => {
        workspaceAgent.value = `c-2`;
        answer = (path) => text(path, `plan`);
        mount(`docs/plan.md`);
        await settle();
        expect(reads).toEqual([{ path: `docs/plan.md`, agent: `c-2` }]);
    });
});

// The desktop app opened one document on its own: that document is the window's to change, and nothing else in its
// folder, whose file server refuses those writes anyway.
describe(`a document window`, () => {
    const documentWindow = (file: string): void => {
        window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:4100`, token: `t`, id: `f`, name: file, path: `/home/me/notes`, file };
    };

    it(`edits its own document`, async () => {
        documentWindow(`drafts/letter.txt`);
        answer = (path) => text(path, `Dear Ann,`);
        const element = mount(`drafts/letter.txt`);
        await settle();
        expect(element.querySelector(`.code-view`)?.getAttribute(`data-editable`)).toBe(`true`);
    });

    it(`opens any other file of the folder read-only`, async () => {
        documentWindow(`drafts/letter.txt`);
        answer = (path) => text(path, `milk, eggs`);
        const element = mount(`drafts/list.txt`);
        await settle();
        expect(element.querySelector(`.code-view`)?.getAttribute(`data-editable`)).toBe(`false`);
        expect(element.querySelector(`[aria-label="Save file"]`)).toBeNull();
        expect(element.textContent).toContain(`Read-only`);
    });

    it(`tells a viewer that edits through its own backend that the file is not the window's to write`, async () => {
        documentWindow(`drafts/letter.docx`);
        register([`docx`], `path`);
        const other = mount(`drafts/budget.docx`);
        await settle();
        expect(other.querySelector(`.fake-viewer`)?.getAttribute(`data-read-only`)).toBe(`true`);
        app?.unmount();
        const own = mount(`drafts/letter.docx`);
        await settle();
        expect(own.querySelector(`.fake-viewer`)?.getAttribute(`data-read-only`)).toBe(`false`);
    });
});

// ONLYOFFICE keeps its own document, so its unsaved edits are only what it says: counted with the edit buffers for the
// window's close guard, and let go when the viewer goes, since it is told to save on leaving.
describe(`a viewer's own unsaved work`, () => {
    it(`counts for the file while its editor says so`, async () => {
        register([`docx`], `path`);
        mount(`brief.docx`);
        await settle();
        reportUnsaved?.(true);
        expect([...externalDirtyPaths.value]).toEqual([`brief.docx`]);
        reportUnsaved?.(false);
        expect([...externalDirtyPaths.value]).toEqual([]);
    });

    // The editor outlives the tab (kept to come back to, still saving), so the tab going says nothing about its edits.
    it(`still counts once the tab has gone, until the editor says it saved`, async () => {
        register([`docx`], `path`);
        mount(`brief.docx`);
        await settle();
        reportUnsaved?.(true);
        app?.unmount();
        app = undefined;
        expect([...externalDirtyPaths.value]).toEqual([`brief.docx`]);
        reportUnsaved?.(false);
        expect([...externalDirtyPaths.value]).toEqual([]);
    });

    it(`still counts when the reader turns to the file's text instead`, async () => {
        register([`docx`], `path`);
        const element = mount(`brief.docx`);
        await settle();
        reportUnsaved?.(true);
        [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Text`))?.click();
        await settle();
        expect(element.querySelector(`.fake-viewer`)).toBeNull();
        expect([...externalDirtyPaths.value]).toEqual([`brief.docx`]);
    });
});

// An extension activated again (a language change) registers the same viewer anew: the tab it draws is not reloaded,
// which would throw away an editor, a scroll position, a zoom.
it(`keeps a viewer that registers again as itself`, async () => {
    register([`pdf`], `blob`);
    const element = mount(`report.pdf`);
    await settle();
    expect(setups).toBe(1);
    // Deactivated and activated again in one go, as the host does.
    disposables.pop()?.dispose();
    register([`pdf`], `blob`);
    await settle();
    expect(element.querySelector(`.fake-viewer`)?.textContent).toContain(`viewer of report.pdf`);
    expect(setups).toBe(1);
});

// A local window's file server derives text too, so a viewer that can't draw its file yet may show that meanwhile.
describe(`the text slot`, () => {
    it(`hands a viewer the file's text reading in a local window`, async () => {
        window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:4100`, token: `t`, id: `f`, name: `notes`, path: `/home/me/notes` };
        register([`docx`], `path`);
        const element = mount(`brief.docx`);
        await settle();
        expect(element.querySelector(`.fake-viewer .derived-text`)?.textContent).toBe(`text of brief.docx`);
    });

    it(`hands nothing in the workspace, where the viewer's own card stands`, async () => {
        register([`docx`], `path`);
        const element = mount(`brief.docx`);
        await settle();
        expect(element.querySelector(`.fake-viewer`)?.textContent).toBe(`viewer of brief.docx`);
        expect(element.querySelector(`.derived-text`)).toBeNull();
    });
});

// Floating over the content rather than the whole viewer: a banner above the content (a file changed on disk) keeps its
// Reload uncovered.
it(`floats Copy over the content, not over the lines above it`, async () => {
    answer = (path) => text(path, `café au lait`, { lossy: true });
    const element = mount(`menu.txt`);
    await settle();
    const copy = element.querySelector(`[aria-label="Copy file content"]`);
    expect(copy?.closest(`.min-h-0.flex-1`)?.querySelector(`.code-view`)).not.toBeNull();
    expect(copy?.closest(`.min-h-0.flex-1`)?.textContent).not.toContain(`isn't UTF-8`);
});

// A tab restored while its sandbox is asleep: the edge would answer every read with a 502, which used to stand on the
// tab as "Request failed (502)." long after the sandbox had woken.
describe(`a sandbox that is not answering`, () => {
    afterEach(() => useEditBuffers().forget(`notes.txt`));

    it(`reads nothing, draws the text's outline, and reads the file the moment it answers`, async () => {
        silent();
        answer = (path) => text(path, `hello`);
        const element = mount(`notes.txt`);
        await settle();
        await pastReveal();
        expect(reads).toEqual([]);
        expect(element.querySelector(`[aria-busy="true"]`)).not.toBeNull();
        expect(element.textContent).not.toContain(`failed`);

        answering();
        await settle();
        expect(reads.map((read) => read.path)).toEqual([`notes.txt`]);
        expect(element.querySelector(`.code-view`)?.textContent).toBe(`hello`);
    });

    it(`keeps a file already on screen, and reconciles it against disk once the sandbox is back`, async () => {
        answer = (path) => text(path, `first`);
        const element = mount(`notes.txt`);
        await settle();
        expect(element.querySelector(`.code-view`)?.textContent).toBe(`first`);

        silent();
        await settle();
        expect(element.querySelector(`.code-view`)?.textContent).toBe(`first`);
        expect(reads).toHaveLength(1);

        answer = (path) => text(path, `second`);
        answering();
        await settle();
        expect(reads).toHaveLength(2);
        expect(element.querySelector(`.code-view`)?.textContent).toBe(`second`);
    });

    it(`takes back a failure the silence caused, and reads again when it answers`, async () => {
        answer = () => Promise.reject(new Error(`Request failed (502).`));
        const element = mount(`notes.txt`);
        await settle();
        expect(element.textContent).toContain(`Request failed (502).`);

        silent();
        await settle();
        expect(element.textContent).not.toContain(`Request failed`);

        answer = (path) => text(path, `hello`);
        answering();
        await settle();
        expect(element.querySelector(`.code-view`)?.textContent).toBe(`hello`);
    });

    it(`opens a viewer that reads through its own backend once the sandbox answers`, async () => {
        register([`docx`], `path`);
        silent();
        const element = mount(`brief.docx`);
        await settle();
        expect(element.querySelector(`.fake-viewer`)).toBeNull();

        answering();
        await settle();
        expect(element.querySelector(`.fake-viewer`)?.textContent).toBe(`viewer of brief.docx`);
    });
});

it(`saves an editable session file into its pinned checkout after the Workspace switches`, async () => {
    const path = `docs/session-save.txt`;
    answer = (file) => ({ ...text(file, `session baseline`), shared: false });
    const element = mount(path, { scope: `c-save` });
    await settle();
    expect(element.querySelector(`.code-view`)?.getAttribute(`data-editable`)).toBe(`true`);
    workspaceAgent.value = `c-other`;
    saveSurface?.(`session edit`);
    await settle();
    expect(saveText).toHaveBeenCalledWith(path, `session edit`, expect.any(String), { agent: `c-save` });
    expect(useEditBuffers({ agent: `c-save` }).bufferOf(path)).toBe(`session edit`);
    expect(useEditBuffers({ agent: `c-other` }).bufferOf(path)).toBeUndefined();
});
