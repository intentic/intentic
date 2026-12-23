// A note's page beside an open section: what it says once the note is removed under it, and what Keep writes.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";
import type { NotesFolder, NoteSummary } from "@intentic/sandbox-contract/schemas/notes";
import { rpcKey } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { inSetup, provided } from "../../../../testing/inSetup";
import { forgetOperations, startOperation } from "../../../../workbench/operations/operations";
import { DOCUMENT_FILES, type DocumentFiles, useMemoryDocument } from "../memory/useMemoryDocument";
import NotePage from "./NotePage.vue";

const PATH = `knowledge/tea.md`;
const TEA = `---\ntitle: Tea\n---\n\nGreen, never black.\n`;

const files = new Map<string, string>();
const saveText = jest.fn<DocumentFiles[`saveText`]>(async (path, text) => {
    files.set(path, text);
});
const workspace: DocumentFiles = { readFile: async (path) => files.get(path), saveText };

const FOLDER: Omit<NotesFolder, `notes`> = { folder: `knowledge`, extension: `intentic.knowledge`, managed: true, keepDays: 60 };
const tea = (): NoteSummary => ({ path: PATH, title: `Tea`, bytes: files.get(PATH)?.length ?? 0, conversations: 0, opens: [], keep: false, leaves: 60 });
// What the sandbox last answered for its notes.
const list = (...notes: NoteSummary[]): void => void queryClient.setQueryData(rpcKey(`notes.list`), { folders: [{ ...FOLDER, notes }] });

const gone = jest.fn();
let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    files.set(PATH, TEA);
    list(tea());
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(NotePage, { path: PATH, onGone: gone }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.component(`RouterLink`, { render: () => h(`a`) });
    app.directive(`tooltip`, {});
    app.provide(DOCUMENT_FILES, workspace);
    app.mount(host);
    await settled();
    return host;
};
const settled = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) {
        await Promise.resolve();
        await nextTick();
    }
};
const remove = async (): Promise<void> => {
    files.delete(PATH);
    list();
    await settled();
};

// The page's own document, as another reader of the same file holds it.
const readers: (() => void)[] = [];
const held = () => {
    const { result, stop } = inSetup(() => useMemoryDocument(PATH), { provides: [provided(DOCUMENT_FILES, workspace)] });
    readers.push(stop);
    return result;
};

afterEach(async () => {
    const { draft, load } = held();
    files.clear();
    await load();
    draft.value = ``;
    app?.unmount();
    app = undefined;
    queryClient.clear();
    forgetOperations();
    gone.mockClear();
    for (const stop of readers.splice(0)) {
        stop();
    }
    saveText.mockClear();
    document.body.innerHTML = ``;
});

it(`says a note removed under its open page is gone, so nothing there can save it back`, async () => {
    const el = await mount();
    expect(el.textContent).toContain(`in 60 days of work`);

    await remove();

    expect(el.textContent).toContain(`This note is gone.`);
    expect(el.querySelector(`[contenteditable], textarea`)).toBeNull();
});

it(`leaves words typed and not saved where they are when the note is removed under them`, async () => {
    const el = await mount();
    held().draft.value = `${TEA}And hot.\n`;

    await remove();

    expect(el.textContent).not.toContain(`This note is gone.`);
    expect(held().draft.value).toContain(`And hot.`);
});

it(`writes Keep into the note's own header, leaving its words alone`, async () => {
    const el = await mount();
    el.querySelector<HTMLInputElement>(`input[aria-label="Keep"], [role="switch"]`)?.click();
    await settled();

    expect(saveText).toHaveBeenCalledWith(PATH, `---\ntitle: Tea\nkeep: true\n---\n\nGreen, never black.\n`);
});

it(`closes once its deletion has ended, and stays, saying why, when the note could not be deleted`, async () => {
    const el = await mount();
    const deletion = `agent-settings/notes/${PATH}/delete`;

    await startOperation(deletion, { what: `Deleting Tea`, failed: `Couldn't delete the note.`, task: () => Promise.reject(new Error(`read-only disk`)) });
    await settled();
    expect(gone).not.toHaveBeenCalled();
    expect(el.textContent).toContain(`read-only disk`);

    await startOperation(deletion, { what: `Deleting Tea`, failed: `Couldn't delete the note.`, task: async () => undefined });
    await settled();
    expect(gone).toHaveBeenCalledTimes(1);
});
