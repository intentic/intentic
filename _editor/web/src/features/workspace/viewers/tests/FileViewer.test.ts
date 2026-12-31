// The open-file dispatcher mounted for real: which surface a tab ends on, and what it hands that surface. jsdom, since
// what is asserted is what is on screen.
import "@intentic/testing/dom";
import type { ViewScope } from "../../../../app/workspaceScope";
import type { WorkspaceFile } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";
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
// A viewer's first read of the whole file: its bytes at once, unless a test has it refused.
let bytesAnswer = (): Promise<Blob> => Promise.resolve(new Blob([`bytes`]));
let byteReads = 0;
// The rest of the client stays real: the viewer's imports reach sandboxJson too.
const sandboxClient = { ...(await import("../../../../client/sandbox/sandboxClient")) };
jest.doMock("../../../../client/sandbox/sandboxClient", () => ({
    ...sandboxClient,
    sandboxBlob: (path: string) => Promise.resolve(new Blob([`bytes of ${path}`])),
    sandboxBlobProgress: () => {
        byteReads += 1;
        return bytesAnswer();
    },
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
// What installs a file, for a reader who may: asked for by its path alone here.
const installed: string[] = [];
const installAsk = { ...(await import("../../../../models/install/installAsk")) };
jest.doMock("../../../../models/install/installAsk", () => ({
    ...installAsk,
    workspaceInstall: (path: string) => (path.endsWith(`.exe`) ? () => void installed.push(path) : undefined),
}));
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
            return () => h(`section`, { class: name, "data-editable": String(props.editable) }, props.code ?? props.source);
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

// An extension's viewer: says what it was handed, and can say its editor holds unsaved work.
const FakeViewer = defineComponent({
    props: { path: String, blob: Blob, agent: String, readOnly: Boolean, unsaved: Function },
    emits: [`download`],
    setup: (props) => {
        setups += 1;
        // SAFETY: FileViewer hands a `path` viewer `unsaved` as a report function (pathViewerProps), or nothing.
        reportUnsaved = props.unsaved as ((dirty: boolean) => void) | undefined;
        return () =>
            h(`article`, { class: `fake-viewer`, "data-read-only": String(props.readOnly), "data-blob": String(props.blob !== undefined) }, `viewer of ${props.path}`);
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

const mountIn = mounting();
// `readOnly` draws it as a look; `scope` is the copy a surface around it names (the side panel's), none for the Workspace's;
// `size` is the file's size as the tree knows it. The tab moves to another file through `at`, and closes on `undefined`.
const mount = (path: string, options: { readOnly?: true; scope?: string; size?: number } = {}) => {
    const at = ref<string | undefined>(path);
    const element = mountIn(
        {
            setup: () => () =>
                at.value === undefined
                    ? undefined
                    : h(FileViewer, {
                          path: at.value,
                          readOnly: options.readOnly,
                          meta: options.size === undefined ? undefined : { name: path, path, type: `file` as const, size: options.size },
                      }),
        },
        {},
        options.scope === undefined ? {} : { provides: [{ key: VIEW_SCOPE, value: ref({ agent: options.scope }) }] },
    );
    const code = () => element.querySelector(`.code-view`);
    return { element, at, code, editable: () => code()?.getAttribute(`data-editable`), viewer: () => element.querySelector(`.fake-viewer`) };
};
const press = (element: HTMLElement, label: string): void => [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(label))?.click();

// Reads and chunk loads resolve on the microtask queue; a macrotask turn and a render later, the surface is drawn.
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    await nextTick();
};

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
    byteReads = 0;
    reads.length = 0;
    saveText.mockReset();
    saveSurface = undefined;
    answer = (path) => ({ present: false, path });
    bytesAnswer = () => Promise.resolve(new Blob([`bytes`]));
    writable = (path) => path.length >= 0;
    for (const path of [`notes.txt`, `other.txt`]) {
        useEditBuffers().forget(path);
    }
});

// A 30 MB PDF said "This file is 31.5 MB, too large to preview here" (2026-11-25): nothing is refused for its size now.
describe(`a large file`, () => {
    it(`past what a click should commit a tab to, is read only on the reader's word`, async () => {
        register([`pdf`], `blob`);
        const { element, viewer } = mount(`atlas.pdf`, { size: BLOB_CONFIRM_BYTES + 1 });
        await settle();
        expect([viewer(), byteReads]).toEqual([null, 0]);

        press(element, `Open here`);
        await settle();
        expect([viewer()?.getAttribute(`data-blob`), byteReads]).toEqual([`true`, 1]);
    });

    it(`falls back to its text where a server from before any size was served refuses it`, async () => {
        register([`pdf`], `blob`);
        bytesAnswer = () => Promise.reject(new SandboxHttpError(413, `file too large`));
        const { element } = mount(`scan.pdf`, { size: 30 * 1024 * 1024 });
        await settle();
        expect(element.querySelector(`.derived-text`)?.textContent).toBe(`text of scan.pdf`);
    });
});

it(`offers an app's installer to be installed, where another file nothing draws is its text`, async () => {
    const setup = mount(`ToolSetup.exe`);
    await settle();
    expect(setup.element.querySelector(`.derived-text`)).toBeNull();
    press(setup.element, `Install`);
    expect(installed).toEqual([`ToolSetup.exe`]);

    const other = mount(`face.woff2`);
    await settle();
    expect(other.element.querySelector(`.derived-text`)?.textContent).toBe(`text of face.woff2`);
});

describe(`a viewer that registers after the tab opened`, () => {
    it(`takes the tab over from the file's text, and hands it back when it goes`, async () => {
        const { element, viewer } = mount(`report.pdf`);
        const derived = () => element.querySelector(`.derived-text`)?.textContent;
        await settle();
        const before = [viewer()?.textContent, derived()];
        register([`pdf`], `blob`);
        await settle();
        const during = [viewer()?.textContent, derived()];
        disposables.pop()?.dispose();
        await settle();
        expect([before, during, [viewer()?.textContent, derived()]]).toEqual([
            [undefined, `text of report.pdf`],
            [`viewer of report.pdf`, undefined],
            [undefined, `text of report.pdf`],
        ]);
    });

    // A recording opened on a fresh load went to its text and a Download button: the viewers extension hadn't activated yet.
    it(`is waited for while the extension host is still activating, the file's text never derived meanwhile`, async () => {
        extensionHostStarted.value = true;
        const { element, viewer } = mount(`take.wav`);
        await settle();
        expect(element.querySelector(`.derived-text`)).toBeNull();
        register([`wav`], `blob`);
        extensionsLoaded.value = true;
        await settle();
        expect(viewer()?.textContent).toBe(`viewer of take.wav`);
    });

    // An extension activated again (a language change) registers the same viewer anew: the tab it draws is not reloaded,
    // which would throw away an editor, a scroll position, a zoom.
    it(`is kept as itself when it is the one that drew the tab`, async () => {
        register([`pdf`], `blob`);
        const { viewer } = mount(`report.pdf`);
        await settle();
        disposables.pop()?.dispose();
        register([`pdf`], `blob`);
        await settle();
        expect([viewer()?.textContent, setups]).toEqual([`viewer of report.pdf`, 1]);
    });
});

// A new file's tab opens before the watcher has reported the write that made it, so that change is heard while the tab
// is still on its first read: there is no text on screen yet to reconcile it against, and the read starts over.
describe(`a change heard before the file has been read`, () => {
    it(`ends on the file's text, not on a spinner that never stops`, async () => {
        let firstRead: (() => void) | undefined;
        answer = (path) => new Promise((resolve) => (firstRead = () => resolve(text(path, ``))));
        const { editable } = mount(`notes.txt`);
        await settle();
        answer = (path) => text(path, ``);
        markWorkspaceChanged([`notes.txt`]);
        await settle();
        firstRead?.();
        await settle();
        expect([editable(), reads.length]).toEqual([`true`, 2]);
    });

    it(`reads a file whose first read failed again, and drops the failure`, async () => {
        answer = () => Promise.reject(new Error(`The disk is full.`));
        const { element, code } = mount(`notes.txt`);
        await settle();
        expect(element.textContent).toContain(`The disk is full.`);
        answer = (path) => text(path, `hello`);
        markWorkspaceChanged([`notes.txt`]);
        await settle();
        expect(element.textContent).not.toContain(`The disk is full.`);
        expect(code()?.textContent).toBe(`hello`);
    });

    it(`is read again on the reader's press where its read failed and nothing on disk changed`, async () => {
        answer = () => Promise.reject(new Error(`The disk is full.`));
        const { element, code } = mount(`notes.txt`);
        await settle();
        answer = (path) => text(path, `hello`);
        [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Try again`))?.click();
        await settle();
        expect(element.textContent).not.toContain(`The disk is full.`);
        expect([code()?.textContent, reads.length]).toEqual([`hello`, 2]);
    });
});

// The desktop app opened one document on its own: that document is the window's to change, and nothing else in its
// folder, whose file server refuses those writes anyway.
const documentWindow = (file: string): void => {
    window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:4100`, token: `t`, id: `f`, name: file, path: `/home/me/notes`, file };
};

describe(`whether the file can be typed into`, () => {
    it.each<[what: string, arrange: () => void, path: string, options: { readOnly?: true }, editable: boolean]>([
        [`any file, by its owner`, () => undefined, `notes.txt`, {}, true],
        [`a file inside the member's edit fence`, () => (writable = (path) => path.startsWith(`docs/`)), `docs/a.txt`, {}, true],
        [`a file outside it`, () => (writable = (path) => path.startsWith(`docs/`)), `src/b.ts`, {}, false],
        // What is on screen holds replacement characters, so a save would change the file.
        [`bytes that are not UTF-8`, () => (answer = (path) => text(path, `caf\uFFFD`, { lossy: true })), `menu.txt`, {}, false],
        [`a look beside the reader's section`, () => undefined, `notes.txt`, { readOnly: true }, false],
        [`a document window's own document`, () => documentWindow(`drafts/letter.txt`), `drafts/letter.txt`, {}, true],
        [`another file of that window's folder`, () => documentWindow(`drafts/letter.txt`), `drafts/list.txt`, {}, false],
    ])(`%s`, async (_, arrange, path, options, editable) => {
        answer = (file) => text(file, `text`);
        arrange();
        const drawn = mount(path, options);
        await settle();
        expect([drawn.editable(), drawn.element.querySelector(`[aria-label="Save file"]`) !== null]).toEqual([String(editable), editable]);
    });

    it.each<[what: string, arrange: () => void, options: { readOnly?: true }, readOnly: boolean]>([
        [`its document`, () => documentWindow(`brief.docx`), {}, false],
        [`another file of a document window's folder`, () => documentWindow(`letter.docx`), {}, true],
        [`a look`, () => undefined, { readOnly: true }, true],
    ])(`is told to a viewer that writes through its own backend: %s`, async (_, arrange, options, readOnly) => {
        arrange();
        register([`docx`], `path`);
        const { viewer } = mount(`brief.docx`, options);
        await settle();
        expect(viewer()?.getAttribute(`data-read-only`)).toBe(String(readOnly));
    });
});

it(`draws a file outside the member's areas as a folder not shared with them, not as the daemon's sentence`, async () => {
    const sentence = `outside your access to this workspace, which holds docs`;
    answer = () => Promise.reject(new SandboxHttpError(403, sentence, { message: sentence, reason: `area` }));
    const { element } = mount(`finance/q3.txt`);
    await settle();
    expect(element.textContent).toContain(`This folder isn't shared with you`);
    expect(element.textContent).not.toContain(sentence);
});

// The Workspace may hold the same path open with unsaved work in the one buffer a path has.
it(`shows what is on disk in a look, and leaves the unsaved work on that path alone`, async () => {
    const edit = useEditBuffers();
    edit.setBaseline(`notes.txt`, `old`);
    edit.setBuffer(`notes.txt`, `mine, unsaved`);
    answer = (path) => text(path, `new on disk`);
    const { code } = mount(`notes.txt`, { readOnly: true });
    await settle();
    expect([code()?.textContent, edit.baselineOf(`notes.txt`), edit.bufferOf(`notes.txt`)]).toEqual([`new on disk`, `old`, `mine, unsaved`]);
});

it(`reads the copy named by the surface around it without switching the Workspace, else the Workspace's own`, async () => {
    answer = (path) => text(path, `plan`);
    mount(`docs/plan.md`, { scope: `c-9` });
    await settle();
    expect(workspaceAgent.value).toBeUndefined();
    workspaceAgent.value = `c-2`;
    mount(`docs/plan.md`);
    await settle();
    expect(reads).toEqual([
        { path: `docs/plan.md`, agent: `c-9` },
        { path: `docs/plan.md`, agent: `c-2` },
    ]);
});

// ONLYOFFICE keeps its own document, so its unsaved edits are only what it says; its editor outlives the tab (kept to
// come back to, still saving), so the tab going says nothing about them.
it(`counts a viewer's unsaved work for the file until its editor says it saved, the tab closed or not`, async () => {
    register([`docx`], `path`);
    const { element, at, viewer } = mount(`brief.docx`);
    await settle();
    reportUnsaved?.(true);
    press(element, `Text`);
    await settle();
    expect([viewer(), [...externalDirtyPaths.value]]).toEqual([null, [`brief.docx`]]);
    at.value = undefined;
    await settle();
    expect([...externalDirtyPaths.value]).toEqual([`brief.docx`]);
    reportUnsaved?.(false);
    expect([...externalDirtyPaths.value]).toEqual([]);
});

// A tab restored while its sandbox is asleep: the edge would answer every read with a 502, which used to stand on the
// tab as "Request failed (502)." long after the sandbox had woken.
describe(`a sandbox that is not answering`, () => {
    it(`is not read from, and the file is read the moment it answers`, async () => {
        register([`docx`], `path`);
        silent();
        answer = (path) => text(path, `hello`);
        const { code } = mount(`notes.txt`);
        const { viewer } = mount(`brief.docx`);
        await settle();
        expect([reads, viewer()]).toEqual([[], null]);
        answering();
        await settle();
        expect([code()?.textContent, viewer()?.textContent]).toEqual([`hello`, `viewer of brief.docx`]);
    });

    it(`keeps a file already on screen, and reconciles it against disk once the sandbox is back`, async () => {
        answer = (path) => text(path, `first`);
        const { code } = mount(`notes.txt`);
        await settle();
        silent();
        await settle();
        expect([code()?.textContent, reads.length]).toEqual([`first`, 1]);
        answer = (path) => text(path, `second`);
        answering();
        await settle();
        expect([code()?.textContent, reads.length]).toEqual([`second`, 2]);
    });

    it(`takes back a failure the silence caused`, async () => {
        answer = () => Promise.reject(new Error(`Request failed (502).`));
        const { element } = mount(`notes.txt`);
        await settle();
        expect(element.textContent).toContain(`Request failed (502).`);
        silent();
        await settle();
        expect(element.textContent).not.toContain(`Request failed`);
    });
});

describe(`a save`, () => {
    it(`goes into the checkout the file was read from after the Workspace switches`, async () => {
        const path = `docs/session-save.txt`;
        answer = (file) => ({ ...text(file, `session baseline`), shared: false });
        mount(path, { scope: `c-save` });
        await settle();
        workspaceAgent.value = `c-other`;
        saveSurface?.(`session edit`);
        await settle();
        expect(saveText).toHaveBeenCalledWith(path, `session edit`, expect.any(String), { agent: `c-save` });
        expect(useEditBuffers({ agent: `c-save` }).bufferOf(path)).toBe(`session edit`);
        expect(useEditBuffers({ agent: `c-other` }).bufferOf(path)).toBeUndefined();
    });

    // The write is awaited while the reader goes on: it used to settle whatever file was open when it ended, filling
    // that one's tab and buffer with this one's text.
    it(`still under way when the reader opens another file settles its own file, and leaves that one alone`, async () => {
        answer = (path) => text(path, `disk of ${path}`);
        let written = (): void => undefined;
        saveText.mockImplementationOnce(() => new Promise((resolve) => (written = resolve)));
        const { at, code } = mount(`notes.txt`);
        await settle();
        const edit = useEditBuffers();
        edit.setBuffer(`notes.txt`, `typed`);
        saveSurface?.(`typed`);
        await settle();
        at.value = `other.txt`;
        await settle();
        written();
        await settle();
        expect([code()?.textContent, edit.bufferOf(`other.txt`), edit.isDirty(`notes.txt`)]).toEqual([`disk of other.txt`, `disk of other.txt`, false]);
    });

    it(`leaves what was typed while it was under way unsaved, not overwritten`, async () => {
        answer = (path) => text(path, `disk`);
        let written = (): void => undefined;
        saveText.mockImplementationOnce(() => new Promise((resolve) => (written = resolve)));
        mount(`notes.txt`);
        await settle();
        const edit = useEditBuffers();
        edit.setBuffer(`notes.txt`, `one`);
        saveSurface?.(`one`);
        await settle();
        edit.setBuffer(`notes.txt`, `one two`);
        written();
        await settle();
        expect([edit.baselineOf(`notes.txt`), edit.bufferOf(`notes.txt`), edit.isDirty(`notes.txt`)]).toEqual([`one`, `one two`, true]);
    });
});

it(`says nothing over the next file when a reload is overtaken by opening it`, async () => {
    answer = (path) => text(path, `disk`);
    const { element, at, code } = mount(`notes.txt`);
    await settle();
    useEditBuffers().setBuffer(`notes.txt`, `mine`);
    answer = (path) => text(path, `newer`);
    markWorkspaceChanged([`notes.txt`]);
    await settle();
    answer = (path) => (path === `notes.txt` ? new Promise(() => undefined) : text(path, `other`));
    press(element, `Reload`);
    await settle();
    at.value = `other.txt`;
    await settle();
    expect(code()?.textContent).toBe(`other`);
});
