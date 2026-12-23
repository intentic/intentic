// The Memory group is a list of the AGENTS.md files the agent reads, read off the workspace tree, each opening its page
// beside Settings; writing the workspace's own when there is none, and bringing memory over, are its two actions.
// Mounted, since what is under test is what the group offers and where a press goes.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, effectScope, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import type { NotesFolder } from "@intentic/sandbox-contract/schemas/notes";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";

const tree = ref<readonly WorkspaceTreeEntry[]>([]);
const loaded = ref(true);
const files = new Map<string, string>();
const readFile = jest.fn(async (path: string) => files.get(path));
const saveText = jest.fn(async (path: string, text: string): Promise<void> => {
    files.set(path, text);
});
jest.doMock(`../../../../models/workspace/tree/useWorkspaceTree`, () => ({
    useWorkspaceTree: () => ({ tree, hasSnapshot: computed(() => loaded.value), readFile, saveText }),
}));

const revealSideView = jest.fn();
jest.doMock(`../../../../workbench/side/sideViews`, () => ({ revealSideView }));
jest.doMock(`../../../../workbench/side/sideTabs`, () => ({ sideDocked: ref(true) }));

// The notes the sandbox last answered with (GET /notes), none unless a test says so.
const { queryClient } = await import(`../../../../lib/queryPersistence`);
const { rpcKey } = await import(`../../../../lib/queryKeys`);
const listNotes = (...folders: NotesFolder[]): void => void queryClient.setQueryData(rpcKey(`notes.list`), { folders });

const { default: AgentMemory } = await import("./AgentMemory.vue");
const { useMemoryDocument } = await import("./useMemoryDocument");

const file = (path: string, size: number): WorkspaceTreeEntry => ({ name: `AGENTS.md`, path, type: `file`, size });

let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(AgentMemory) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(host);
    await nextTick();
    return host;
};

afterEach(() => {
    tree.value = [];
    queryClient.clear();
    loaded.value = true;
    files.clear();
    revealSideView.mockClear();
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

const buttonSaying = (text: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll(`button`)].find((button) => button.textContent?.includes(text));
const chips = (el: HTMLElement): string[] => [...el.querySelectorAll(`[data-memory-chip]`)].map((chip) => chip.textContent?.trim() ?? ``);

it(`shows the workspace's file and each folder's as chips, and opens one beside the section`, async () => {
    tree.value = [file(`AGENTS.md`, 400), { name: `shop`, path: `shop`, type: `dir`, children: [file(`shop/AGENTS.md`, 120)] }];
    const el = await mount();

    expect(chips(el)).toEqual([`AGENTS.md`, `shop`]);
    expect(el.textContent).toContain(`Every turn`);
    expect(el.textContent).toContain(`Turns inside`);
    expect(buttonSaying(`Write memory`)).toBeUndefined();

    el.querySelectorAll<HTMLButtonElement>(`[data-memory-chip]`)[1]?.click();
    expect(revealSideView).toHaveBeenCalledWith(`memory`, { path: `shop/AGENTS.md` }, { keep: false });
});

it(`offers to write the workspace's file when there is none, opening its empty page kept`, async () => {
    const el = await mount();

    expect(chips(el)).toEqual([]);
    expect(el.textContent).toContain(`Nothing yet`);
    expect(el.textContent).not.toContain(`Turns inside`);
    buttonSaying(`Write memory`)?.click();

    expect(revealSideView).toHaveBeenCalledWith(`memory`, { path: `AGENTS.md` }, { keep: true });
});

it(`does not call the file missing before the tree has answered`, async () => {
    loaded.value = false;
    const el = await mount();

    expect(el.textContent).not.toContain(`Nothing yet`);
    expect(buttonSaying(`Write memory`)).toBeUndefined();
});

it(`brings memory over from another assistant in a dialog, then opens the file it landed in`, async () => {
    files.set(`AGENTS.md`, `Be brief.`);
    const el = await mount();
    expect(el.textContent).not.toContain(`Paste its answer`);

    buttonSaying(`Import`)?.click();
    await nextTick();
    await nextTick();
    const links = [...document.querySelectorAll<HTMLAnchorElement>(`a[data-assistant]`)];
    expect(links.map((link) => link.textContent?.trim())).toEqual([`ChatGPT`, `Claude`, `Gemini`, `Grok`]);
    expect(links[0]?.href).toMatch(/^https:\/\/chatgpt\.com\/\?q=Export%20everything/u);
    expect(links.every((link) => link.target === `_blank` && link.rel.includes(`noopener`))).toBe(true);

    const field = document.querySelector<HTMLTextAreaElement>(`#memory-import-answer`);
    if (field === null) {
        throw new Error(`no answer field`);
    }
    field.value = `## About me\n\nWrites in Polish.`;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
    buttonSaying(`Add to memory`)?.click();
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();

    expect(files.get(`AGENTS.md`)).toMatch(/^Be brief\.\n\n<!-- intentic:imported-memory:start -->\n## Imported memory\n\n## About me/u);
    expect(revealSideView).toHaveBeenCalledWith(`memory`, { path: `AGENTS.md` }, { keep: false });
});

const note = (title: string, conversations: number, over: Partial<NotesFolder[`notes`][number]> = {}): NotesFolder[`notes`][number] => ({
    path: `knowledge/${title.toLowerCase()}.md`,
    title,
    bytes: 300,
    conversations,
    opens: [],
    keep: false,
    ...over,
});
const folderOf = (...held: NotesFolder[`notes`]): NotesFolder => ({ folder: `knowledge`, extension: `intentic.knowledge`, managed: true, keepDays: 60, notes: held });
const rows = (el: HTMLElement): string[] => [...el.querySelectorAll(`[data-note]`)].map((row) => row.getAttribute(`aria-label`) ?? ``);

it(`lists the notes agents look up under the files every turn reads, most opened first, and opens one beside the section`, async () => {
    listNotes(folderOf(note(`Unread`, 0, { leaves: 9 }), note(`Tea`, 2, { leaves: 50 }), note(`Failover`, 7, { keep: true })));
    const el = await mount();

    expect(el.textContent).toContain(`When needed`);
    // The count, and for the one nobody opened how long it still has.
    expect(rows(el)).toEqual([
        `Failover, Opened by: 7 conversations, Kept`,
        `Tea, Opened by: 2 conversations`,
        `Unread, Opened by: Nobody yet, Removed in 9 days of work`,
    ]);

    el.querySelectorAll<HTMLButtonElement>(`[data-note]`)[1]?.click();
    expect(revealSideView).toHaveBeenCalledWith(`note`, { path: `knowledge/tea.md` });
});

it(`draws the few most opened notes, and the rest behind one press`, async () => {
    listNotes(folderOf(...Array.from({ length: 12 }, (_, index) => note(`Note ${index}`, index))));
    const el = await mount();

    expect(rows(el)).toHaveLength(8);
    buttonSaying(`All 12`)?.click();
    await nextTick();
    expect(rows(el)).toHaveLength(12);
    buttonSaying(`Fewer`)?.click();
    await nextTick();
    expect(rows(el)).toHaveLength(8);
});

it(`says nothing of notes where no extension keeps any, and that there are none yet where one does`, async () => {
    const without = await mount();
    expect(without.textContent).not.toContain(`When needed`);
    app?.unmount();

    tree.value = [file(`AGENTS.md`, 400)];
    listNotes(folderOf());
    const empty = await mount();
    expect(empty.textContent).toContain(`When needed`);
    expect(empty.textContent).toContain(`Nothing yet`);
});

it(`keeps an unwatched save refusal and holds a remounted tab until its retry lands without losing later edits`, async () => {
    const page = () => useMemoryDocument(`project/AGENTS.md`);
    const first = effectScope();
    const opened = first.run(page)!;
    await opened.load();
    opened.draft.value = `first edit`;
    const refused = Promise.withResolvers<void>();
    saveText.mockImplementationOnce(() => refused.promise);
    const pending = opened.commit(opened.draft.value);
    first.stop();
    refused.reject(new Error(`disk full`));
    await pending;

    const second = effectScope();
    const retry = second.run(page)!;
    await retry.load();
    expect(retry.error.value?.detail).toContain(`disk full`);
    expect(retry.draft.value).toBe(`first edit`);
    const writing = Promise.withResolvers<void>();
    saveText.mockImplementationOnce(() => writing.promise);
    const written = retry.commit(retry.draft.value);
    second.stop();
    const third = effectScope();
    const current = third.run(page)!;
    expect(current.saving.value).toBe(true);
    await current.commit(`duplicate`);
    current.draft.value = `later edit`;
    writing.resolve();
    await written;
    expect(current.onDisk.value).toBe(`first edit`);
    expect(current.draft.value).toBe(`later edit`);
    expect(current.error.value).toBeUndefined();
    expect(current.saving.value).toBe(false);
    third.stop();
});
