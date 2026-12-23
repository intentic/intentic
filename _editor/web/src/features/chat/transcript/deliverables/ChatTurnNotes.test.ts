// The notes a finished turn wrote, under its answer: only the markdown files in a folder of notes, each opening where it
// can be read, with an Undo that lasts as long as the change waits uncommitted.
import "@intentic/testing/dom";
import type { NotesFolder, NoteSummary } from "@intentic/sandbox-contract/schemas/notes";
import type { RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { IconStub } from "@intentic/ui/testing";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { rpcKey } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import type { ActionFailure } from "../../../../models/changes/actionRuns";
import { CHAT_SURFACE, type ChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { closeAllTabs, sideDocked, useSidePanel } from "../../../../workbench/side/sideTabs";
import ChatTurnNotes from "./ChatTurnNotes.vue";
import { NOTE_CHANGES, type NoteChanges } from "./noteChanges";

const TEA = `knowledge/tea.md`;
const TEA_NOTE: NoteSummary = { path: TEA, title: `Tea is served at four`, bytes: 80, conversations: 0, opens: [], keep: false };
const FOLDER: Omit<NotesFolder, `notes`> = { folder: `knowledge`, extension: `intentic.knowledge`, managed: true, keepDays: 60 };
// What the sandbox last answered for its notes.
const list = (...notes: NoteSummary[]): void => void queryClient.setQueryData(rpcKey(`notes.list`), { folders: [{ ...FOLDER, notes }] });

const changed = (repo: string, over: Partial<Pick<RepoChanges, `staged` | `unstaged`>>): RepoChanges => ({ repo, branch: `main`, conflicted: [], staged: [], unstaged: [], ...over });
const added = { path: TEA, status: `added`, additions: 3, deletions: 0 } as const;
const repos = ref<RepoChanges[]>([]);
const failures = ref<ReadonlyMap<string, ActionFailure>>(new Map());
const discardGroups = jest.fn<NoteChanges[`discardGroups`]>(async () => undefined);
const changes: NoteChanges = { repos: computed(() => repos.value), discarding: computed(() => []), discardGroups, failures: computed(() => failures.value) };

const panel = useSidePanel();

let app: App | undefined;
const openFile = jest.fn<(path: string, line?: number) => void>();
const mount = (paths: readonly string[], surface: ChatSurface = { imageUrl: () => undefined, openFile }): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(ChatTurnNotes, { paths }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.provide(CHAT_SURFACE, surface);
    app.provide(NOTE_CHANGES, changes);
    app.mount(element);
    return element;
};
const button = (element: HTMLElement, name: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll<HTMLButtonElement>(`button`)].find((entry) => entry.getAttribute(`aria-label`)?.startsWith(name));

beforeEach(() => {
    sideDocked.value = true;
    list(TEA_NOTE);
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
    closeAllTabs();
    repos.value = [];
    failures.value = new Map();
    sideDocked.value = false;
    discardGroups.mockClear();
    openFile.mockClear();
});

it(`names the notes among a turn's markdown files, and draws nothing for a turn that wrote none`, () => {
    const element = mount([`README.md`, TEA, `knowledge/decision/use-fly.md`]);
    expect([...element.querySelectorAll(`button`)].map((entry) => entry.getAttribute(`aria-label`))).toEqual([
        `Open the note Tea is served at four`,
        `Open the note Use fly`,
    ]);
    app?.unmount();

    expect(mount([`README.md`]).querySelector(`section`)).toBeNull();
});

it(`opens a landed note's page beside the chat, and one not landed yet as the conversation's own file`, () => {
    const element = mount([TEA, `knowledge/new.md`]);
    button(element, `Open the note Tea`)?.click();
    expect(panel.tabs.value).toEqual([expect.objectContaining({ view: `note`, input: { path: TEA } })]);
    expect(openFile).not.toHaveBeenCalled();

    button(element, `Open the note New`)?.click();
    expect(openFile).toHaveBeenCalledWith(`knowledge/new.md`);
});

it(`takes a note back while it waits uncommitted, from the repository that holds it`, async () => {
    const element = mount([TEA]);
    // Not landed, or already committed: nothing here to take back.
    expect(button(element, `Undo`)).toBeUndefined();

    repos.value = [
        changed(`shop`, { unstaged: [added] }),
        changed(`root`, { unstaged: [added] }),
    ];
    await nextTick();
    button(element, `Undo`)?.click();
    await new Promise((resolve) => setTimeout(resolve));

    expect(discardGroups).toHaveBeenCalledWith([{ repo: `root`, paths: [TEA] }]);
    expect(element.textContent).toContain(`Undone`);
    expect(button(element, `Undo`)).toBeUndefined();
    expect(button(element, `Open the note`)?.disabled).toBe(true);
});

it(`says why a note could not be taken back, and goes on offering it`, async () => {
    repos.value = [changed(`root`, { staged: [added] })];
    discardGroups.mockImplementationOnce(async () => {
        failures.value = new Map([[`root`, { action: `Discard failed`, detail: `index.lock exists` }]]);
    });
    const element = mount([TEA]);
    button(element, `Undo`)?.click();
    await new Promise((resolve) => setTimeout(resolve));

    expect(element.querySelector(`[role="alert"]`)?.textContent).toBe(`index.lock exists`);
    expect(button(element, `Undo`)).toBeDefined();
    expect(element.textContent).not.toContain(`Undone`);
});
