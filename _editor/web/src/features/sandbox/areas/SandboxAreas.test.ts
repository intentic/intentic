// Pins what the page decides rather than displays: an open area writes as it changes, a folderless one is never sent
// (the daemon refuses it), a rename can't drop folders picked a moment ago, and the picker never offers a folder the
// schema would refuse. jsdom: renders and reads the mounted DOM.
import "@intentic/testing/dom";
import { STATE_DIR, WORKSPACE_ROOT as root } from "@intentic/constants";
import type { Area, AreasList, AreaWrite } from "@intentic/sandbox-contract/schemas/areas";
import type { MemberSelf } from "@intentic/sandbox-contract/schemas/members";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { IconStub } from "@intentic/ui/testing";
import { waitFor } from "@intentic/testing/bun";
import { type App, computed, createApp, h, nextTick, ref, ref as shallow } from "vue";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
const areas = ref<AreasList[`areas`]>([]);
// Upserts like the real route: creating an area opens it immediately, so a mock that didn't add the row would leave
// the creation test asserting against a page that never redrew.
const save = jest.fn<(area: AreaWrite) => Promise<unknown>>().mockImplementation(async (area) => {
    areas.value = [...areas.value.filter((entry) => entry.id !== area.id), area];
    return { ok: true };
});
const remove = jest.fn<(id: string) => Promise<unknown>>().mockResolvedValue({ ok: true });

jest.mock(`../../../models/sandbox/access/useAreas`, () => ({
    useAreas: () => ({
        areas,
        labelOf: (id: string) => id,
        loaded: computed(() => ({ state: `ready`, data: areas.value, refreshing: false, refreshError: undefined })),
        save: { mutateAsync: save, isPending: ref(false) },
        remove: { mutateAsync: remove, isPending: ref(false) },
    }),
}));

// The cards the rows report: an area hands over the assistants homed inside its folders, which the page derives
// rather than stores, so the suite needs the roster the derivation reads.
const roles = ref([
    { id: `support-bot`, label: `Support bot`, capabilities: [], workspace: { startIn: `web/support` } },
    { id: `scribe`, label: `Scribe`, capabilities: [], workspace: { startIn: `docs` } },
]);
jest.mock(`../../../models/sandbox/roles/useRoles`, () => ({ useRoles: () => ({ roles, connected: ref([]), isConnected: () => false }) }));

const role = ref<string>(`owner`);
// Read live: the reader's access is one for the page, built once from the active sandbox, as in the app.
jest.mock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ active: computed(() => ({ tier: role.value })) }) }));
// What the reader's own answer says they run and where they are fenced, below the owner.
const self = ref<MemberSelf | undefined>(undefined);
const realMembers = { ...(await import("../../../client/sandbox/useMembers")) };
jest.mock(`../../../client/sandbox/useMembers`, () => ({ ...realMembers, selfMember: () => computed(() => self.value) }));

// <FolderPicker>'s own reads; this suite is about the page, so the tree is a fixture and nothing is fetched lazily.
const tree = ref<WorkspaceTreeEntry[]>([]);
jest.mock(`../../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: fakeSandboxRpc({ workspace: { children: jest.fn(async () => ({ entries: [], hidden: 0 })) } }),
}));
jest.mock(`../../../client/sandbox/useSandboxQuery`, () => {
    // Imported inside the factory so the mock owns its own bindings, not this file's.
    return {
        useSandboxQuery: () => ({
            query: { data: computed(() => ({ root, tree: tree.value, hidden: 0 })), isPending: shallow(false) },
            error: shallow(undefined),
            loaded: computed(() => ({ state: `ready`, data: { root, tree: tree.value, hidden: 0 }, refreshing: false, refreshError: undefined })),
        }),
    };
});

const { default: SandboxAreas } = await import("./SandboxAreas.vue");
const { forgetAutosaves } = await import("../../../workbench/autosave/autosave");

let app: App | undefined;
// Icon is registered app-wide in the real app; a stand-in keeps this off the whole UI plugin.
const mount = (): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxAreas) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};

// The facts a row states about itself, in the pills it states them in — the picker's chips are `ui-chip`, not these.
const badges = (el: HTMLElement): string[] => [...el.querySelectorAll(`.ui-status-pill`)].map((pill) => (pill.textContent ?? ``).trim());

const buttonLabelled = (el: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => (button.textContent ?? ``).includes(label));

// A row's name IS its rename control (<InlineRename>): the button reads as the name with the verb behind it for a
// screen reader, so that whole string is what identifies the row.
const nameControl = (el: HTMLElement, name: string): HTMLButtonElement =>
    [...el.querySelectorAll(`button`)].find((button) => button.textContent === `${name}, Rename area`)!;

const openRow = async (el: HTMLElement, name: string): Promise<void> => {
    nameControl(el, name)
        .closest(`.group`)!
        .dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
    await nextTick();
};

// The picker teleports its panel into the document body, so its rows are searched from there.
const folderRow = (name: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll(`button`)].find((button) => (button.textContent ?? ``).trim() === name);

// Its opener is the field group's last button: the chips for what is already picked come first.
const openFolderPicker = async (el: HTMLElement): Promise<void> => {
    const group = [...el.querySelectorAll<HTMLElement>(`[role="group"][aria-label="Folders"]`)].at(-1)!;
    [...group.querySelectorAll(`button`)].at(-1)!.click();
    await nextTick();
};

const pickFolder = async (el: HTMLElement, path: string): Promise<void> => {
    await openFolderPicker(el);
    folderRow(path)!.click();
    await nextTick();
};

const type = async (field: HTMLInputElement, value: string): Promise<void> => {
    field.value = value;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
};

beforeEach(() => {
    jest.useRealTimers();
    save.mockClear();
    remove.mockClear();
    role.value = `owner`;
    self.value = undefined;
    areas.value = [{ id: `support`, label: `Support desk`, folders: [`web/support`] }];
    tree.value = [
        { name: `web`, path: `web`, type: `dir`, children: [{ name: `support`, path: `web/support`, type: `dir`, children: [] }] },
        { name: `docs`, path: `docs`, type: `dir`, children: [] },
        // The control plane: no area may name it, so the picker must not offer it.
        { name: STATE_DIR, path: STATE_DIR, type: `dir`, children: [] },
        // Ignored, like node_modules anywhere else.
        { name: `node_modules`, path: `node_modules`, type: `dir`, ignored: true },
    ];
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    // What the last test left waiting or refused is module state, and would be said in the next.
    forgetAutosaves();
    document.body.innerHTML = ``;
});

it(`writes an open area as it changes, with no Save button anywhere`, async () => {
    const el = mount();
    await openRow(el, `Support desk`);
    expect(buttonLabelled(el, `Save`)).toBeUndefined();

    await pickFolder(el, `docs`);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![0].folders).toEqual([`web/support`, `docs`]);
});

// The write waits a moment to gather one decision, and closing the row or leaving the page inside that moment sends it
// rather than dropping it: Access mounts only the part that is open, so a tab switch is an unmount.
it(`sends what was typed a moment ago when the row closes or the page goes`, async () => {
    const el = mount();
    await openRow(el, `Support desk`);
    await type(el.querySelector<HTMLInputElement>(`input[id="area-brief-support"]`)!, `Tickets and replies`);
    await openRow(el, `Support desk`);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].brief).toBe(`Tickets and replies`);

    await openRow(el, `Support desk`);
    await type(el.querySelector<HTMLInputElement>(`input[id="area-brief-support"]`)!, `The help centre`);
    app?.unmount();
    app = undefined;
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]![0].brief).toBe(`The help centre`);
});

// The write sent on the way out is answered after the page has gone: a refusal is kept with the area and said when it
// is open again, where it used to land in a component nobody would draw again.
it(`says a refusal of what was sent on the way out when the area is opened again`, async () => {
    save.mockRejectedValueOnce(new Error(`Write unavailable`));
    const first = mount();
    await openRow(first, `Support desk`);
    await type(first.querySelector<HTMLInputElement>(`input[id="area-brief-support"]`)!, `Tickets and replies`);
    app?.unmount();
    document.body.innerHTML = ``;
    expect(save).toHaveBeenCalledTimes(1);

    const el = mount();
    await openRow(el, `Support desk`);
    await waitFor(() => expect(el.textContent).toContain(`Write unavailable`));
});

it(`holds the write while an area holds no folder, and says what it is waiting for`, async () => {
    const el = mount();
    await openRow(el, `Support desk`);

    el.querySelector<HTMLButtonElement>(`button[aria-label="Remove web/support"]`)!.click();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 600));

    // A grant with no reader is what the daemon refuses; the page says so instead of sending one.
    expect(save).not.toHaveBeenCalled();
    expect(el.textContent).toContain(`Pick at least one folder`);

    // Closing drops the half-made draft: what the row reads is what is stored.
    await openRow(el, `Support desk`);
    expect(el.textContent).toContain(`web/support`);
});

it(`keeps a folder picked a moment ago when the name is committed`, async () => {
    const el = mount();
    await openRow(el, `Support desk`);
    await pickFolder(el, `docs`);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));

    nameControl(el, `Support desk`).click();
    await nextTick();
    const field = el.querySelector<HTMLInputElement>(`input[aria-label="Area name"]`)!;
    await type(field, `Help centre`);
    field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]![0]).toMatchObject({ id: `support`, label: `Help centre`, folders: [`web/support`, `docs`] });
});

// The write sends the area whole from the open draft, which used to be the area as it was when opened: a line another
// manager or a second window wrote meanwhile was taken back by the reader's next change. The draft follows the stored
// area wherever the reader has not changed it, without writing for it, and the write carries both.
it(`keeps what changed elsewhere in the open area when the reader's own change saves`, async () => {
    const el = mount();
    await openRow(el, `Support desk`);

    areas.value = [{ id: `support`, label: `Support desk`, folders: [`web/support`], brief: `Tickets and replies` }];
    await nextTick();
    expect(el.querySelector<HTMLInputElement>(`input[id="area-brief-support"]`)!.value).toBe(`Tickets and replies`);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(save).not.toHaveBeenCalled();

    await pickFolder(el, `docs`);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![0]).toEqual({ id: `support`, label: `Support desk`, brief: `Tickets and replies`, folders: [`web/support`, `docs`] });
});

// Each save names the revision of the area its draft stands on. One refused as made from a copy since replaced is moved
// onto the area the refusal hands back and saved once more, naming it: a folder added elsewhere stays, unsaid, and a
// line both sides wrote keeps the reader's, which is the one thing said.
const staleArea = (current: Area & { revision: string }): SandboxHttpError =>
    new SandboxHttpError(409, `this area changed since it was read`, {}, { reason: `stale`, current });
const storedAt = (revision: string) => async (area: Area) => {
    areas.value = [...areas.value.filter((entry) => entry.id !== area.id), { ...area, revision }];
    return { ok: true, revision };
};

it(`moves a save refused as stale onto the area as stored, and saves it once more`, async () => {
    areas.value = [{ id: `support`, label: `Support desk`, folders: [`web/support`], revision: `r1` }];
    save.mockRejectedValueOnce(staleArea({ id: `support`, label: `Support desk`, folders: [`web/support`, `web/faq`], revision: `r2` }));
    save.mockImplementationOnce(storedAt(`r3`));
    const el = mount();
    await openRow(el, `Support desk`);

    await type(el.querySelector<HTMLInputElement>(`input[id="area-brief-support"]`)!, `Tickets`);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(save.mock.calls[0]![0]).toEqual({ id: `support`, label: `Support desk`, brief: `Tickets`, folders: [`web/support`], revision: `r1` });
    expect(save.mock.calls[1]![0]).toEqual({ id: `support`, label: `Support desk`, brief: `Tickets`, folders: [`web/support`, `web/faq`], revision: `r2` });
    await waitFor(() => expect(el.textContent).toContain(`web/faq`));
    expect(el.textContent).not.toContain(`changed elsewhere`);
});

it(`says which of the reader's changes replaced one made elsewhere to the area`, async () => {
    areas.value = [{ id: `support`, label: `Support desk`, folders: [`web/support`], revision: `r1` }];
    save.mockRejectedValueOnce(staleArea({ id: `support`, label: `Support desk`, brief: `Theirs`, folders: [`web/support`], revision: `r2` }));
    save.mockImplementationOnce(storedAt(`r3`));
    const el = mount();
    await openRow(el, `Support desk`);

    await type(el.querySelector<HTMLInputElement>(`input[id="area-brief-support"]`)!, `Mine`);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(save.mock.calls[1]![0]).toMatchObject({ brief: `Mine`, revision: `r2` });
    await waitFor(() => expect(el.textContent).toContain(`Also changed elsewhere: What it is. Your version was saved.`));
});

it(`refuses to create an area until it has both a name and a folder, then opens it`, async () => {
    const el = mount();
    buttonLabelled(el, `New area`)!.click();
    await nextTick();

    const create = (): HTMLButtonElement => buttonLabelled(el, `Create`)!;
    expect(create().disabled).toBe(true);

    await type(el.querySelector<HTMLInputElement>(`input[aria-label="Area name"]`)!, `Marketing site`);
    expect(create().disabled).toBe(true);
    expect(el.textContent).toContain(`Pick at least one folder`);

    await pickFolder(el, `docs`);
    expect(create().disabled).toBe(false);

    create().click();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![0]).toEqual({ id: `marketing-site`, label: `Marketing site`, folders: [`docs`] });

    // Named it, now say what it is: the new row is the open one.
    await waitFor(() => expect(el.querySelector(`input[id="area-brief-marketing-site"]`)).not.toBeNull());
});

it(`never offers the sandbox's own configuration as a folder`, async () => {
    const el = mount();
    await openRow(el, `Support desk`);
    await openFolderPicker(el);

    expect(folderRow(`docs`)).not.toBeUndefined();
    expect(folderRow(`.intentic`)).toBeUndefined();
    expect(folderRow(`node_modules`)).toBeUndefined();
});

it(`names the assistants an area hands over, and keeps naming them while the row is open`, async () => {
    const el = mount();

    // Homed at `web/support`, which this area covers; the other card lives in `docs`, which it does not.
    expect(badges(el)).toContain(`Support bot`);
    expect(badges(el)).not.toContain(`Scribe`);
    expect(badges(el)).toContain(`web/support`);

    await openRow(el, `Support desk`);
    // The folders are the drawer's to edit, so their badge steps aside; who the area hands over is edited nowhere.
    expect(badges(el)).not.toContain(`web/support`);
    expect(badges(el)).toContain(`Support bot`);
});

it(`shows a member the areas and none of the controls`, async () => {
    role.value = `collaborator`;
    const el = mount();

    expect(el.textContent).toContain(`Support desk`);
    expect(el.textContent).toContain(`The owner, Full access, or someone given People and access decides who sees which folders.`);
    expect(buttonLabelled(el, `New area`)).toBeUndefined();
    expect(el.querySelector(`[aria-label="Delete area"]`)).toBeNull();
    // Nothing to open: a member cannot edit what is behind the name.
    expect(el.querySelector(`[aria-expanded]`)).toBeNull();
});

// People & access decides who sees which folders too, but never moves the fence it is held to itself: that one stays
// with the owner and Full access, as the daemon holds it (areas.routes.ts).
it(`lets someone given People & access edit every area but the ones they are fenced to`, async () => {
    role.value = `collaborator`;
    self.value = { tier: `collaborator`, agents: `run`, edit: `none`, areas: [`support`], manages: [`people`] };
    areas.value = [
        { id: `support`, label: `Support desk`, folders: [`web/support`] },
        { id: `docs`, label: `Docs`, folders: [`docs`] },
    ];
    const el = mount();

    expect(buttonLabelled(el, `New area`)?.disabled).toBe(false);
    expect(nameControl(el, `Docs`)?.textContent).toBe(`Docs, Rename area`);
    expect([...el.querySelectorAll(`button`)].some((button) => button.textContent === `Support desk, Rename area`)).toBe(false);
    expect(el.querySelectorAll(`[aria-label="Delete area"]`)).toHaveLength(1);
    expect(el.textContent).toContain(`The areas your own access is held to are changed by the owner or someone with Full access.`);
});
