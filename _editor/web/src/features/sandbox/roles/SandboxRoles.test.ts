// The Roles page: what each change of a role sends, whole and once, and that no write is lost to a page left, a role
// removed or a change made elsewhere.
import { WORKSPACE_ROOT } from "@intentic/constants";
import "@intentic/testing/dom";
import type { AccessProfile, AccessProfileEntry } from "@intentic/sandbox-contract/schemas/access-profiles";
import { type Role, type RolesList, type RoleWrite, TURN_BRIEFING_NOTES } from "@intentic/sandbox-contract/schemas/roles";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import type { BrowserAccount } from "../../extensions/useBrowserAccounts";
import { waitFor } from "@intentic/testing/bun";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { type App, computed, createApp, h, nextTick, ref, ref as shallow } from "vue";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";

const roles = ref<RolesList[`roles`]>([]);
// Upserts like the real route; creating a role opens it immediately, so a mock that didn't add the role would leave
// creation tests asserting against a page that never redrew.
const save = jest.fn<(role: RoleWrite) => Promise<unknown>>().mockImplementation(async (role) => {
    roles.value = [...roles.value.filter((entry) => entry.id !== role.id), role];
    return { ok: true };
});
const remove = jest.fn<(id: string) => Promise<unknown>>().mockResolvedValue({ ok: true });

jest.doMock(`../../../models/sandbox/roles/useRoles`, () => ({
    useRoles: () => ({
        roles,
        connected: ref([]),
        isConnected: () => false,
        loaded: computed(() => ({ state: `ready`, data: roles.value, refreshing: false, refreshError: undefined })),
        save: { mutateAsync: save, isPending: ref(false) },
        remove: { mutateAsync: remove, isPending: ref(false) },
    }),
}));

const accounts = ref<BrowserAccount[]>([]);
jest.doMock(`../../extensions/useBrowserAccounts`, () => ({
    useBrowserAccounts: () => ({
        accounts,
        accountOf: (id: string) => accounts.value.find((entry) => entry.id === id),
        loaded: computed(() => ({ state: `ready`, data: accounts.value, refreshing: false, refreshError: undefined })),
        iconsWhile: () => computed(() => new Map()),
        refresh: async () => undefined,
    }),
}));

// Stubbed separately from the query mock below, which answers everything with a workspace tree; this suite is about the
// role, so the kit answers empty.
jest.doMock(`./useRoleKit`, () => {
    const idle = { mutateAsync: jest.fn().mockResolvedValue({ ok: true }), isPending: shallow(false) };
    return {
        useRoleKit: () => ({
            kit: computed(() => ({ prompt: ``, skills: [] })),
            loaded: computed(() => ({ state: `ready`, data: undefined, refreshing: false, refreshError: undefined })),
            readSkill: jest.fn(),
            savePrompt: idle,
            saveSkill: idle,
            removeSkill: idle,
        }),
        typedPrompt: () => undefined,
        holdPrompt: () => undefined,
    };
});

// A real small tree, not empty, since "the picker lists your folders" is the actual claim under test; the file is here
// to be filtered out.
const tree = ref<WorkspaceTreeEntry[]>([]);
// <FolderPicker>'s lazy listing, the one daemon call the page itself makes.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: fakeSandboxRpc({ workspace: { children: jest.fn(async () => ({ entries: [], hidden: 0 })) } }),
}));
// Every name the graph imports from the raw client, since bun links an ESM import against exactly what this factory
// returns; nothing here calls it.
jest.doMock(`../../../client/sandbox/sandboxClient`, () => ({
    sandboxJson: jest.fn(),
    sandboxRequest: jest.fn(),
    sandboxError: jest.fn(async () => new Error(`unused`)),
}));
jest.doMock(`../../../client/sandbox/useSandboxQuery`, () => {
    const answer = computed(() => ({ root: WORKSPACE_ROOT, tree: tree.value, hidden: 0, repos: [] }));
    return {
        useSandboxQuery: () => ({
            query: { data: answer, isPending: shallow(false) },
            error: shallow(undefined),
            loaded: computed(() => ({ state: `ready`, data: answer.value, refreshing: false, refreshError: undefined })),
        }),
    };
});

// The access profiles, for the Access tab: which hold the open role, the write of one, and the one that moves the role.
const profiles = ref<AccessProfileEntry[]>([]);
const saveProfile = jest.fn<(change: { readonly next: AccessProfile }) => Promise<unknown>>().mockImplementation(async ({ next }) => {
    const held = profiles.value.find((entry) => entry.id === next.id);
    profiles.value = [...profiles.value.filter((entry) => entry !== held), { ...next, origin: `sandbox`, holders: held?.holders }];
    return { ok: true, holders: [] };
});
const holdRole = jest.fn(async ({ role, profile }: { readonly role: string; readonly profile: string | undefined }) => {
    profiles.value = profiles.value.map((entry) => {
        const others = (entry.roles ?? []).filter((each) => each !== role);
        return { ...entry, roles: entry.id === profile ? [...others, role] : others };
    });
    return { ok: true };
});
jest.doMock(`../../../models/sandbox/access/useAccessProfiles`, () => ({
    useAccessProfiles: () => ({
        available: computed(() => true),
        loaded: computed(() => ({ state: `ready`, data: profiles.value, refreshing: false, refreshError: undefined })),
        profiles,
        save: { mutateAsync: saveProfile, isPending: ref(false) },
        hold: { mutateAsync: holdRole, isPending: ref(false) },
    }),
    useProfileList: () => profiles,
}));
const peopleRight = ref(true);
jest.doMock(`../../../client/sandbox/access/useAccess`, () => ({
    useAccess: () => ({ holds: () => peopleRight.value, tier: computed(() => `owner`) }),
}));

// The voices a language can be given are the sandbox's to list, and have a suite of their own (speaks/RoleByVoice.test.ts).
jest.doMock(`../agent-settings/behaviour/voice/VoiceList.vue`, () => ({ default: { render: () => null } }));

const { default: SandboxRoles } = await import("./SandboxRoles.vue");
const { flushAutosave, forgetAutosaves } = await import("../../../workbench/autosave/autosave");

// No logo, so <BrandMark> falls back to its glyph tier, the same as a site the manifest has no mark for.
const account = (id: string, platform: string): BrowserAccount => ({ id, platform, site: platform, logo: undefined, icon: `globe` });

let app: App | undefined;
let router: Router;
// Icon is registered app-wide in the real app; a stand-in keeps this off the whole UI plugin.
const mount = (props: { open?: string } = {}): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxRoles, props) });
    app.use(PrimeVue);
    // Carries the icon name through as an attribute, so a test can assert which glyph a row wears, not just that it
    // wears one.
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    // Who else holds a role's access (the roster, the bots) is a cached read of its own.
    app.use(VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) });
    // The open role is written to the address, so the page needs a router to write it to.
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/`, component: { render: () => null } }] });
    app.use(router);
    app.mount(el);
    return el;
};

const text = (el: HTMLElement): string => el.textContent ?? ``;
const buttonLabelled = (el: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => (button.textContent ?? ``).includes(label));
const nameField = (el: HTMLElement): HTMLInputElement => el.querySelector<HTMLInputElement>(`input[aria-label="Name this role"]`)!;
const byAriaLabel = (el: HTMLElement, label: string): HTMLElement | undefined =>
    el.querySelector<HTMLElement>(`[aria-label="${label}"]`) ?? undefined;
// Rename rides the open role's heading (<InlineRename>): the name itself is the press target, and says the verb.
const nameControl = (el: HTMLElement, name: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll<HTMLButtonElement>(`h3 button`)].find((button) => (button.textContent ?? ``).trim() === `${name}, Rename role`);

const tileFor = (el: HTMLElement, id: string): HTMLButtonElement => {
    const role = roles.value.find((entry) => entry.id === id)!;
    return [...el.querySelectorAll<HTMLButtonElement>(`[role="group"][aria-label="Your roles"] button[aria-pressed]`)].find(
        (button) => button.getAttribute(`aria-label`) === (role.label ?? role.id),
    )!;
};
const removeControl = (el: HTMLElement, id: string): HTMLButtonElement =>
    tileFor(el, id).parentElement!.querySelector<HTMLButtonElement>(`button[aria-label="Remove this role"]`)!;
const openRole = async (el: HTMLElement, id: string): Promise<void> => {
    const tile = tileFor(el, id);
    if (tile.getAttribute(`aria-pressed`) !== `true`) {
        tile.click();
    }
    await waitFor(() => expect(el.querySelector(`[role="tab"]`)).not.toBeNull());
};

// PrimeVue's ToggleSwitch is a checkbox under its skin; flips it by the label text beside it.
const toggleSwitch = (el: HTMLElement, label: string): void => {
    const row = [...el.querySelectorAll(`label`)].find((entry) => (entry.textContent ?? ``).includes(label))!;
    row.querySelector<HTMLInputElement>(`input[type="checkbox"]`)!.click();
};

// Searched from `document`, not the mounted element, since the picker's <AnchoredOverlay> teleports into the document
// body.
const folderRow = (name: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll(`button`)].find((button) => (button.textContent ?? ``).trim() === name);

// Its opener is the group's last button (the chips for what's already picked come first), reached by the field's own
// group rather than counting `Choose` buttons.
const openFolderPicker = async (el: HTMLElement, field: string): Promise<void> => {
    const group = el.querySelector<HTMLElement>(`[role="group"][aria-label="${field}"]`)!;
    [...group.querySelectorAll(`button`)].at(-1)!.click();
    await nextTick();
};

// Sets the value and dispatches the input event a v-model listens for.
const type = async (field: HTMLInputElement, value: string): Promise<void> => {
    field.value = value;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
};

// The picker hangs off Add account, in the document body like every panel, and stays open through several picks.
const chooseAccounts = async (el: HTMLElement, ids: readonly string[]): Promise<void> => {
    const add = byAriaLabel(el, `Add account`)!;
    // The panel closes on an anchor with no size, which is every element jsdom lays out.
    add.getBoundingClientRect = () => new DOMRect(0, 0, 120, 32);
    add.click();
    for (const id of ids) {
        const option = await waitFor(() => {
            const found = [...document.body.querySelectorAll<HTMLElement>(`[role="option"]`)].find((entry) => text(entry).includes(id));
            expect(found, `no account ${id}`).toEqual(expect.any(Object));
            return found!;
        });
        option.click();
        await nextTick();
    }
};

// Used by every test that needs an open role: name, then Create, then wait for the save.
const addRole = async (el: HTMLElement, name: string): Promise<void> => {
    buttonLabelled(el, `Add a role`)!.click();
    await nextTick();
    await type(nameField(el), name);
    buttonLabelled(el, `Create`)!.click();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await nextTick();
};

// The Access picker is a PrimeVue select under its skin: opened by its own control, then the option clicked in the
// overlay it teleports to the document body.
const pickAccess = async (el: HTMLElement, label: string): Promise<void> => {
    // The panel points at its trigger and closes on one with no size, which is every element jsdom lays out.
    const trigger = el.querySelector<HTMLButtonElement>(`button[aria-haspopup="listbox"][aria-label^="Access:"]`)!;
    trigger.getBoundingClientRect = () => new DOMRect(0, 0, 288, 32);
    trigger.click();
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
    const option = await waitFor(() => {
        // By how it starts: an access says what it limits after its name.
        const found = [...document.body.querySelectorAll(`[role="option"]`)].find((entry) => (entry.textContent ?? ``).trim().startsWith(label));
        expect(found, `no option labelled ${label}`).toEqual(expect.any(Object));
        return found as HTMLElement;
    });
    option.click();
    await nextTick();
};

// Found by role, so a stray button whose label matches a heading can't satisfy it.
const openTab = async (el: HTMLElement, label: string): Promise<void> => {
    const tab = await waitFor(() => {
        const found = [...el.querySelectorAll(`[role="tab"]`)].find((entry) => (entry.textContent ?? ``).trim() === label);
        expect(found, `no tab labelled ${label}`).toEqual(expect.any(Object));
        return found!;
    });
    tab.dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
    // A macrotask, not a tick count, since the panel behind a pill swaps several awaits deep.
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};

beforeEach(() => {
    // The tab, the filter and the open row of the last test are kept, as a reader's are.
    localStorage.clear();
    save.mockClear();
    saveProfile.mockClear();
    holdRole.mockClear();
    profiles.value = [];
    peopleRight.value = true;
    remove.mockClear();
    roles.value = [];
    accounts.value = [account(`reddit-work`, `reddit`), account(`x-company`, `x`), account(`reddit-personal`, `reddit`)];
    tree.value = [
        { name: `app`, path: `app`, type: `dir`, children: [{ name: `src`, path: `app/src`, type: `dir`, children: [] }] },
        { name: `docs`, path: `docs`, type: `dir`, children: [] },
        // Ignored, so it must not be offered as a fence target.
        { name: `node_modules`, path: `node_modules`, type: `dir`, ignored: true },
        { name: `README.md`, path: `README.md`, type: `file` },
    ];
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    // What the last test left waiting or refused is module state, and would be said in the next.
    forgetAutosaves();
    document.body.innerHTML = ``;
});

it(`leaves a role the reader closed closed when the list refreshes`, async () => {
    roles.value = [
        { id: `work`, capabilities: [] },
        { id: `home`, capabilities: [] },
    ];
    const el = mount();
    await nextTick();
    expect(tileFor(el, `work`).getAttribute(`aria-pressed`)).toBe(`true`);

    tileFor(el, `work`).click();
    await nextTick();
    roles.value = [...roles.value];
    await nextTick();

    expect(tileFor(el, `work`).getAttribute(`aria-pressed`)).toBe(`false`);
    expect(tileFor(el, `home`).getAttribute(`aria-pressed`)).toBe(`false`);
    expect(text(el)).not.toContain(`Speaks through`);
});

it(`saves one role holding accounts on two different sites`, async () => {
    const el = mount();
    await addRole(el, `Work`);
    // Opens on "Speaks as" by default, so no tab switch is needed before choosing accounts.
    await chooseAccounts(el, [`reddit-work`, `x-company`]);

    await waitFor(() => expect(save.mock.calls.length).toBeGreaterThan(1), { timeout: 2000 });
    expect(save.mock.calls.at(-1)![0]).toMatchObject({ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`] });
});

// A role called by its own name is called by the new one, unless the reader gave it a name of its own or the new one cannot
// be told from another role's.
it.each([
    [`moves with it`, `Teni`, `Oskar`, `Oskar`],
    [`stays, where the two were not one`, `Jarvis`, `Oskar`, `Jarvis`],
    [`stays, where another role is called that`, `Teni`, `Maks`, `Teni`],
])(`renaming a role: the name it answers to %s`, async (_name, wakeWord, renamed, answersTo) => {
    roles.value = [
        { id: `teni`, label: `Teni`, capabilities: [], wakeWord },
        { id: `max`, label: `Max`, capabilities: [], wakeWord: `Max` },
    ];
    const el = mount({ open: `teni` });
    await openRole(el, `teni`);
    nameControl(el, `Teni`)!.click();
    await nextTick();
    const field = el.querySelector<HTMLInputElement>(`h3 input`)!;
    await type(field, renamed);
    field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(save.mock.calls.at(-1)![0]).toMatchObject({ id: `teni`, label: renamed, wakeWord: answersTo });
});

// Picking limits of its own for a role no access holds makes it one, named after it and holding it alone.
it(`gives a role no access holds one of its own, named after it`, async () => {
    saveProfile.mockClear();
    roles.value = [{ id: `review`, label: `Reviewer`, capabilities: [] }];
    profiles.value = [{ id: `reviewer`, label: `Reviewer`, origin: `sandbox` }];
    const el = mount({ open: `review` });
    await openRole(el, `review`);
    await openTab(el, `Access`);
    await pickAccess(el, `Limits of its own`);
    await waitFor(() => expect(saveProfile).toHaveBeenCalledTimes(1));
    // The name is taken by an access already, so the new one counts on from it.
    expect(saveProfile.mock.calls[0]![0].next).toEqual({ id: `reviewer-2`, label: `Reviewer 2`, roles: [`review`] });
    await waitFor(() => expect(text(el)).toContain(`Only these folders`));
    expect(save).not.toHaveBeenCalled();
});

it(`names the access that holds a role, and moves it onto another one`, async () => {
    roles.value = [{ id: `review`, label: `Reviewer`, capabilities: [] }];
    profiles.value = [
        { id: `read-only`, label: `Read only`, tools: { files: `read`, shell: false }, roles: [`review`], origin: `sandbox` },
        { id: `interns`, label: `Interns`, origin: `sandbox` },
    ];
    const el = mount({ open: `review` });
    await openRole(el, `review`);
    await openTab(el, `Access`);
    expect(text(el)).toContain(`Read only`);

    // Off the access it was on and onto the one picked in one write.
    await pickAccess(el, `Interns`);
    await waitFor(() => expect(holdRole).toHaveBeenCalledTimes(1));
    expect(holdRole).toHaveBeenCalledWith({ role: `review`, profile: `interns` });
    expect(saveProfile).not.toHaveBeenCalled();
    // The card itself is never written for it.
    expect(save).not.toHaveBeenCalled();
});

// Its own access, held by it alone, is edited in place and saved as one write once Save is pressed. Whoever else holds the same access is named first, since the change reaches them.
it(`edits the access that holds a role in place, naming who else it reaches`, async () => {
    saveProfile.mockClear();
    tree.value = [{ name: `docs`, path: `docs`, type: `dir` }];
    roles.value = [
        { id: `review`, label: `Reviewer`, capabilities: [] },
        { id: `triage`, label: `Triage`, capabilities: [] },
    ];
    profiles.value = [{ id: `reviewers`, label: `Reviewers`, roles: [`review`, `triage`], origin: `sandbox`, holders: [`review`, `triage`].map((id) => ({ kind: `role` as const, id, name: id === `triage` ? `Triage` : `Reviewer` })) }];
    try {
        const el = mount({ open: `review` });
        await openRole(el, `review`);
        await openTab(el, `Access`);
        expect(el.querySelector(`[data-shared-with]`)?.textContent).toContain(`Shared with Triage`);
        expect(buttonLabelled(el, `Save`)).toBeUndefined();

        el.querySelector<HTMLButtonElement>(`[data-facet="folders"] button`)!.click();
        await nextTick();
        [...el.querySelectorAll<HTMLButtonElement>(`[role="tab"]`)].find((tab) => (tab.textContent ?? ``).trim() === `Only these folders`)!.click();
        await nextTick();
        // Nothing picked reaches nothing, which nobody means: held until a folder is.
        expect(buttonLabelled(el, `Save`)?.disabled).toBe(true);
        await openFolderPicker(el, `Folders`);
        folderRow(`docs`)!.click();
        await waitFor(() => expect(buttonLabelled(el, `Save`)?.disabled).toBe(false));
        expect(el.querySelector(`[data-role-reach-save]`)?.textContent).toContain(`Changes for them too`);
        // Waiting for its Save, it outlasts a look at another tab, whose own changes save as they are made.
        await openTab(el, `Runs on`);
        expect(buttonLabelled(el, `Save`)).toBeUndefined();
        await openTab(el, `Access`);
        expect(buttonLabelled(el, `Save`)?.disabled).toBe(false);
        buttonLabelled(el, `Save`)!.click();
        await waitFor(() => expect(saveProfile).toHaveBeenCalledTimes(1));
        expect(saveProfile.mock.calls[0]![0].next).toEqual({ id: `reviewers`, label: `Reviewers`, roles: [`review`, `triage`], areas: [`docs/`] });
        expect(save).not.toHaveBeenCalled();
    } finally {
        tree.value = [];
    }
});

it(`leaves the profile picker to someone who runs people and access`, async () => {
    peopleRight.value = false;
    roles.value = [{ id: `review`, capabilities: [] }];
    const el = mount({ open: `review` });
    await openRole(el, `review`);
    await openTab(el, `Access`);
    expect(el.querySelector(`button[aria-haspopup="listbox"][aria-label^="Access:"]`)).toBeNull();
    expect(text(el)).toContain(`Only someone who runs people and access changes what a role may reach.`);
});

it(`keeps the same tab open while switching roles`, async () => {
    roles.value = [
        { id: `work`, capabilities: [] },
        { id: `home`, capabilities: [] },
    ];
    const el = mount();
    await openRole(el, `work`);
    await openTab(el, `Runs on`);

    await openRole(el, `home`);
    await nextTick();

    expect(tileFor(el, `home`).getAttribute(`aria-pressed`)).toBe(`true`);
    expect(
        el.querySelector(`[role="tablist"][aria-label="What to change about this role"] [role="tab"][aria-selected="true"]`)?.textContent?.trim(),
    ).toBe(`Runs on`);
});

it(`switches the details to the picked role and saves the previous role's queued edit`, async () => {
    roles.value = [
        { id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`] },
        { id: `home`, label: `Home`, capabilities: [`reddit-personal`] },
    ];
    const el = mount();
    await openRole(el, `work`);
    byAriaLabel(el, `Stop speaking through reddit-work`)!.click();
    await nextTick();
    expect(save).not.toHaveBeenCalled();

    tileFor(el, `home`).click();
    await nextTick();
    expect(tileFor(el, `work`).getAttribute(`aria-pressed`)).toBe(`false`);
    expect(tileFor(el, `home`).getAttribute(`aria-pressed`)).toBe(`true`);
    expect(el.querySelectorAll(`button[aria-label="Remove this role"]`)).toHaveLength(2);
    const details = document.getElementById(tileFor(el, `home`).getAttribute(`aria-controls`)!);
    expect(details!.querySelector(`button[aria-label="Remove this role"]`)).toBeNull();
    expect(text(el)).toContain(`reddit-personal`);
    expect(text(el)).not.toContain(`x-company`);

    await flushAutosave();
    expect(save.mock.calls).toEqual([[{ id: `work`, label: `Work`, capabilities: [`x-company`] }]]);
});

// Leaving inside the moment the write waits used to take the switch back while it still looked flipped: the page's own
// timer died with it. The write is the app's now, and leaving sends it.
it(`sends a switch flipped just before leaving the page rather than dropping it`, async () => {
    roles.value = [{ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`] }];
    const el = mount();
    await openRole(el, `work`);
    byAriaLabel(el, `Stop speaking through reddit-work`)!.click();
    await nextTick();
    expect(save).not.toHaveBeenCalled();

    app?.unmount();
    app = undefined;
    expect(save.mock.calls).toEqual([[{ id: `work`, label: `Work`, capabilities: [`x-company`] }]]);
});

// The refusal of a write sent on the way out lands after the page has gone; it is kept with the role, said when the role
// is open again, and the next edit is its retry.
it(`says a refusal heard after the page closed when the role is opened again`, async () => {
    roles.value = [{ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`] }];
    save.mockRejectedValueOnce(new Error(`Write unavailable`));
    const first = mount();
    await openRole(first, `work`);
    byAriaLabel(first, `Stop speaking through reddit-work`)!.click();
    await nextTick();
    app?.unmount();
    document.body.innerHTML = ``;
    expect(save).toHaveBeenCalledTimes(1);

    const el = mount();
    await openRole(el, `work`);
    await waitFor(() => expect(text(el)).toContain(`Write unavailable`));

    byAriaLabel(el, `Stop speaking through x-company`)!.click();
    await nextTick();
    expect(text(el)).not.toContain(`Write unavailable`);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2), { timeout: 2000 });
});

it(`removes the selected role without saving its queued edit afterwards`, async () => {
    roles.value = [
        { id: `work`, capabilities: [`reddit-work`] },
        { id: `home`, capabilities: [] },
    ];
    remove.mockImplementationOnce(async (id) => {
        roles.value = roles.value.filter((role) => role.id !== id);
        return { ok: true };
    });
    const el = mount();
    await openRole(el, `work`);
    byAriaLabel(el, `Stop speaking through reddit-work`)!.click();
    await nextTick();
    removeControl(el, `work`).click();
    await nextTick();
    buttonLabelled(document.body, `Remove role`)!.click();
    await waitFor(() => expect(remove).toHaveBeenCalledWith(`work`));
    await nextTick();
    expect(text(el)).not.toContain(`Speaks through`);
    expect(roles.value).toEqual([{ id: `home`, capabilities: [] }]);

    await flushAutosave();
    expect(save).not.toHaveBeenCalled();
});

// Rename writes the whole role, not just the label; dropping the accounts would be a silent loss.
it(`renames a role on Enter, keeping the rest of its role`, async () => {
    roles.value = [{ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`] }];
    const el = mount();
    await openRole(el, `work`);
    nameControl(el, `Work`)!.click();
    await nextTick();
    const field = el.querySelector<HTMLInputElement>(`input[aria-label="Role name"]`)!;
    await type(field, `Work crew`);
    field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const written = save.mock.calls[0]![0];
    expect(written).toMatchObject({ id: `work`, label: `Work crew` });
    // Spread: what the form hands over is Vue's reactive array, which no array matcher reads as a plain one.
    expect([...written.capabilities]).toEqual([`reddit-work`, `x-company`]);
    await nextTick();
    expect(tileFor(el, `work`).getAttribute(`aria-label`)).toBe(`Work crew`);
    expect(tileFor(el, `work`).getAttribute(`aria-pressed`)).toBe(`true`);
});

it(`keeps a refused rename open in the heading so it can be retried`, async () => {
    roles.value = [{ id: `work`, label: `Work`, capabilities: [] }];
    save.mockRejectedValueOnce(new Error(`Write unavailable`));
    const el = mount();
    await openRole(el, `work`);
    nameControl(el, `Work`)!.click();
    await nextTick();
    const field = el.querySelector<HTMLInputElement>(`input[aria-label="Role name"]`)!;
    await type(field, `Work crew`);
    field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    // The refusal floats on the document body, so a card that clips cannot cut it in half.
    await waitFor(() => expect(document.body.querySelector(`[role="alert"]`)?.textContent).toContain(`Write unavailable`));
    expect(field.value).toBe(`Work crew`);
    expect(tileFor(el, `work`).getAttribute(`aria-label`)).toBe(`Work`);
    expect(tileFor(el, `work`).getAttribute(`aria-pressed`)).toBe(`true`);

    field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    await waitFor(() => expect(el.querySelector(`input[aria-label="Role name"]`)).toBeNull());
    expect(tileFor(el, `work`).getAttribute(`aria-label`)).toBe(`Work crew`);
    expect(save).toHaveBeenCalledTimes(2);
});

// A role card's Runs as wins over its model's own card, so a job a small model does well can run lean on any model; Auto
// stores nothing, as a role written before the question existed.
it(`runs a role on the harness profile picked on Runs on, and stores nothing for Auto`, async () => {
    roles.value = [{ id: `work`, capabilities: [], harnessProfile: `lean` }];
    const el = mount();
    await openRole(el, `work`);
    await openTab(el, `Runs on`);
    expect(text(el)).toContain(`Files and a shell, for small models`);

    await openTab(el, `Standard`);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(save.mock.calls[0]![0].harnessProfile).toBe(`standard`);

    await openTab(el, `Auto`);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(save.mock.calls[1]![0]).not.toHaveProperty(`harnessProfile`);
    expect(text(el)).toContain(`As much as its model can carry`);
});

// Few roles name a harness profile or go without a note, so the page's Simple leaves both out until one does.
it(`asks how a plain role runs, and what it is sent, only in Advanced`, async () => {
    roles.value = [{ id: `work`, capabilities: [] }];
    const el = mount();
    await openRole(el, `work`);
    await openTab(el, `Runs on`);
    expect(el.querySelector(`[data-harness-choice]`)).toBeNull();
    await openTab(el, `Advanced`);
    await waitFor(() => expect(el.querySelector(`[data-harness-choice]`)).not.toBeNull());
    await openTab(el, `What it is told`);
    expect(text(el)).toContain(`All ${TURN_BRIEFING_NOTES.length} notes`);
    await openTab(el, `Simple`);
    await waitFor(() => expect(text(el)).not.toContain(`All ${TURN_BRIEFING_NOTES.length} notes`));
});

// Every write sends the role whole from the open draft, which used to be the role as it was when opened: a change made
// meanwhile in a second window, by an agent or by hand was taken back by the reader's next change. The draft follows the
// stored role wherever the reader has not changed it, without writing for it, and the write carries both.
it(`keeps what changed elsewhere in the open role when the reader's own change saves`, async () => {
    roles.value = [{ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`] }];
    const el = mount();
    await openRole(el, `work`);

    roles.value = [{ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`], brief: `Posts for the company` }];
    await flushAutosave();
    expect(save).not.toHaveBeenCalled();

    byAriaLabel(el, `Stop speaking through reddit-work`)!.click();
    await nextTick();
    // And while that change waits to go, one more lands elsewhere.
    roles.value = [{ ...roles.value[0]!, harnessProfile: `lean` }];

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(save.mock.calls[0]![0]).toEqual({
        id: `work`,
        label: `Work`,
        capabilities: [`x-company`],
        brief: `Posts for the company`,
        harnessProfile: `lean`,
    });
});

// Each save names the revision of the role its draft stands on. One the daemon refuses as made from a copy since replaced
// is moved onto the role it hands back, as a refetch would have moved it, and saved once more naming that one: the
// change made elsewhere stays, and nothing is said of it, since the reader never touched that field.
const staleRole = (current: Role & { revision: string }): SandboxHttpError =>
    new SandboxHttpError(409, `this role changed since it was read`, {}, { reason: `stale`, current });
const storedAt = (revision: string) => async (role: Role) => {
    roles.value = [...roles.value.filter((entry) => entry.id !== role.id), { ...role, revision }];
    return { ok: true, revision };
};

it(`moves a save refused as stale onto the role as stored, and saves it once more`, async () => {
    roles.value = [{ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`], revision: `r1` }];
    save.mockRejectedValueOnce(
        staleRole({ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`], brief: `Posts for the company`, revision: `r2` }),
    );
    save.mockImplementationOnce(storedAt(`r3`));
    const el = mount();
    await openRole(el, `work`);

    byAriaLabel(el, `Stop speaking through reddit-work`)!.click();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(save.mock.calls[0]![0]).toEqual({ id: `work`, label: `Work`, capabilities: [`x-company`], revision: `r1` });
    expect(save.mock.calls[1]![0]).toEqual({
        id: `work`,
        label: `Work`,
        capabilities: [`x-company`],
        brief: `Posts for the company`,
        revision: `r2`,
    });
    await waitFor(() => expect(el.querySelector<HTMLTextAreaElement>(`#role-brief`)?.value).toBe(`Posts for the company`));
    expect(text(el)).not.toContain(`changed elsewhere`);

    // The next change names the revision that save left.
    byAriaLabel(el, `Stop speaking through x-company`)!.click();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(3), { timeout: 2000 });
    expect(save.mock.calls[2]![0]).toMatchObject({ capabilities: [], brief: `Posts for the company`, revision: `r3` });
});

// A field the reader changed that was changed elsewhere too keeps the reader's value, and that is the one thing said.
it(`says which of the reader's changes replaced one made elsewhere`, async () => {
    roles.value = [{ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`], revision: `r1` }];
    save.mockRejectedValueOnce(
        staleRole({ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`, `reddit-personal`], revision: `r2` }),
    );
    save.mockImplementationOnce(storedAt(`r3`));
    const el = mount();
    await openRole(el, `work`);

    byAriaLabel(el, `Stop speaking through reddit-work`)!.click();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(save.mock.calls[1]![0]).toEqual({ id: `work`, label: `Work`, capabilities: [`x-company`], revision: `r2` });
    await waitFor(() => expect(text(el)).toContain(`Also changed elsewhere: Speaks through. Your version was saved.`));

    // Said until the next change.
    byAriaLabel(el, `Stop speaking through x-company`)!.click();
    await nextTick();
    expect(text(el)).not.toContain(`Also changed elsewhere`);
});

// Moved and refused again, it is the write's failure like any other, said, and the next change is its retry.
it(`says a save refused as stale a second time as not saved`, async () => {
    roles.value = [{ id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`], revision: `r1` }];
    const current = { id: `work`, label: `Work`, capabilities: [`reddit-work`, `x-company`], revision: `r2` };
    save.mockRejectedValueOnce(staleRole(current)).mockRejectedValueOnce(staleRole({ ...current, revision: `r3` }));
    const el = mount();
    await openRole(el, `work`);

    byAriaLabel(el, `Stop speaking through reddit-work`)!.click();
    await waitFor(() => expect(text(el)).toContain(`Could not save this role.`), { timeout: 2000 });
    expect(save).toHaveBeenCalledTimes(2);
});

it(`refuses a new role whose name is already taken`, async () => {
    roles.value = [{ id: `work`, capabilities: [`reddit-work`] }];
    const el = mount();
    buttonLabelled(el, `Add a role`)!.click();
    await nextTick();
    await type(nameField(el), `Work`);
    expect(text(el)).toContain(`You already have a role called work`);
    buttonLabelled(el, `Create`)!.click();
    await nextTick();
    expect(save).not.toHaveBeenCalled();
});

it(`opens a stored role on what it drops, and stores nothing once it drops none of it`, async () => {
    const dropped = TURN_BRIEFING_NOTES[0]!;
    roles.value = [{ id: `work`, capabilities: [`reddit-work`], briefing: { omit: [dropped.id] } }];
    const el = mount();
    await openRole(el, `work`);
    await openTab(el, `What it is told`);

    // Said on the closed row; the switches are behind it.
    expect(text(el)).toContain(`Without ${dropped.label}`);
    buttonLabelled(el, `${TURN_BRIEFING_NOTES.length - 1} of ${TURN_BRIEFING_NOTES.length} notes`)!.click();
    await nextTick();
    expect(text(el)).toContain(`Finds its way by listing folders`);
    // Switched back on, so the role ends up dropping nothing: the file must then say nothing rather than an empty list.
    toggleSwitch(el, dropped.label);

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(save.mock.calls[0]![0].briefing).toBeUndefined();
});
