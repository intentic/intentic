import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { nextTick } from "vue";
import { externalDirtyPaths, setExternalDirty } from "../../features/workspace/files/externalDirty";
import { useEditBuffers } from "../../models/workspace/files/useEditBuffers";
import { useWorkspaceTabs } from "../../models/workspace/tabs/useWorkspaceTabs";
import { DESKTOP_APP, desktopLinks } from "../../testing/desktopPages";
import { mounting } from "../../testing/mounting";
import { useUnsavedGuard } from "./useUnsavedGuard";

/* A local window's side of the app's close guard: the app hears every turn from clean to dirty and back, and a close it
   held back is answered at once when nothing is unsaved and only on the reader's word otherwise. The window keeps no
   other copy of what was typed in a tab, so a tab's edits go only on the reader's word too. */

const DIRTY = `intentic://window?do=dirty&value=1`;
const CLEAN = `intentic://window?do=dirty&value=0`;
const CLOSE = `intentic://window?do=close&confirmed=1`;

const handed = desktopLinks();
const mount = mounting();

beforeEach(() => {
    window.__INTENTIC_DESKTOP__ = DESKTOP_APP;
});

afterEach(() => {
    delete window.__INTENTIC_DESKTOP__;
    resetSandboxScope();
    setExternalDirty(`b.docx`, false);
});

const mountGuard = (): ReturnType<typeof useUnsavedGuard> => {
    const held: ReturnType<typeof useUnsavedGuard>[] = [];
    mount({
        setup: () => {
            held.push(useUnsavedGuard());
            return () => null;
        },
    });
    return held[0]!;
};

const edit = async (path: string): Promise<void> => {
    const { setBaseline, setBuffer } = useEditBuffers();
    setBaseline(path, `on disk`);
    setBuffer(path, `typed`);
    await nextTick();
};

const askToClose = (): boolean => window.dispatchEvent(new CustomEvent(`intentic:close-requested`));

it(`tells the app when the window turns dirty and clean, whichever editor holds the edits, and once on mount`, async () => {
    mountGuard();
    await edit(`a.md`);
    setExternalDirty(`b.docx`, true);
    await nextTick();
    useEditBuffers().forget(`a.md`);
    await nextTick();
    setExternalDirty(`b.docx`, false);
    await nextTick();
    expect(handed()).toEqual([CLEAN, DIRTY, CLEAN]);
});

it(`agrees to a close at once with nothing unsaved, and otherwise only on the reader's word, naming what would be lost`, async () => {
    const guard = mountGuard();
    askToClose();
    expect(handed()).toEqual([CLEAN, CLOSE]);

    await edit(`a.md`);
    setExternalDirty(`b.docx`, true);
    await nextTick();
    askToClose();
    expect(handed()).toEqual([DIRTY]);
    expect(guard.question.value).toMatchObject({ what: `window`, paths: [`a.md`, `b.docx`] });
    guard.keepOpen();
    expect([guard.asking.value, handed()]).toEqual([false, []]);

    askToClose();
    guard.closeAnyway();
    expect(handed()).toEqual([CLOSE]);
});

it(`closes a tab holding unsaved edits only once the reader agrees, and one without at once`, async () => {
    const guard = mountGuard();
    const { openFile, tabs } = useWorkspaceTabs();
    const { bufferOf } = useEditBuffers();
    const open = (): readonly string[] => tabs.value.map((tab) => tab.id);
    openFile(`a.md`, `keep`);
    openFile(`b.docx`, `keep`);
    openFile(`c.md`, `keep`);
    await edit(`a.md`);
    setExternalDirty(`b.docx`, true);

    guard.closeTab(`c.md`);
    guard.closeTab(`a.md`);
    expect(guard.question.value).toMatchObject({ what: `tab`, paths: [`a.md`] });
    guard.keepOpen();
    expect([open(), bufferOf(`a.md`)]).toEqual([[`a.md`, `b.docx`], `typed`]);

    guard.closeTab(`a.md`);
    guard.closeAnyway();
    guard.closeTab(`b.docx`);
    expect(open()).toEqual([`b.docx`]);
    guard.closeAnyway();
    expect([open(), bufferOf(`a.md`), [...externalDirtyPaths.value]]).toEqual([[], undefined, []]);
});
