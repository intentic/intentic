// A role is saved as a whole card, so every way this panel writes one has to carry the fields it does not show.
import "@intentic/testing/dom";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { nextTick, ref } from "vue";
import { mounting } from "../../../testing/mounting";

const roles = ref<Role[]>([]);
const save = jest.fn<(role: Role) => Promise<unknown>>().mockResolvedValue({ ok: true });
jest.doMock(`../../../models/sandbox/roles/useRoles`, () => ({
    useRoles: () => ({
        roles,
        connected: ref([]),
        isConnected: () => false,
        error: ref(undefined),
        isLoading: ref(false),
        save: { mutateAsync: save, isPending: ref(false) },
        remove: { mutateAsync: jest.fn(), isPending: ref(false) },
    }),
}));
jest.doMock(`../../../models/sandbox/access/useAccessProfiles`, () => ({ useAccessProfiles: () => ({ profiles: ref<AccessProfile[]>([]) }) }));

const { default: DirectoryRoles } = await import("./DirectoryRoles.vue");

const mount = mounting();
// The dialog teleports to the body, so everything is looked for in the document.
const open = async (dir: string, held: Role[] = []): Promise<void> => {
    roles.value = held;
    mount(DirectoryRoles, { modelValue: dir }, {
        plugins: [(app) => app.use(PrimeVue), (app) => app.component(`RouterLink`, { render: () => null })],
    });
    await nextTick();
};
const button = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll(`button`)].find((each) => (each.textContent ?? ``).trim().startsWith(label));
const labelled = (label: string): HTMLElement | null => document.body.querySelector(`[aria-label="${label}"]`);
const press = async (element: HTMLElement | null | undefined): Promise<void> => {
    element!.click();
    await nextTick();
};
// The first field of that name on the page: a row being renamed, before the new card's field further down.
const type = async (label: string, value: string): Promise<HTMLInputElement> => {
    const field = labelled(label) as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
    return field;
};
const saved = async (): Promise<Role> => {
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    return save.mock.calls[0]![0];
};

const docsBot: Role = {
    id: `docs-bot`,
    label: `Docs bot`,
    capabilities: [`reddit-work`],
    brief: `Writes the docs.`,
    context: { repos: [`intentic`] },
    models: [{ provider: `claude`, model: `claude-haiku-4-5` }],
    workspace: { startIn: `docs` },
};

beforeEach(() => save.mockClear());

it(`saves a new role that starts in the clicked folder`, async () => {
    await open(`intentic/_editor`);
    await type(`Name`, `Refactor crew`);
    await type(`What it's for`, `Keeps it tidy`);
    await press(button(`Add role`));
    expect(await saved()).toEqual({
        id: `refactor-crew`,
        label: `Refactor crew`,
        brief: `Keeps it tidy`,
        capabilities: [],
        workspace: { startIn: `intentic/_editor` },
    });
});

// A taken name would silently upsert that other role instead, even one from a different folder.
it(`refuses a name another role already has`, async () => {
    await open(`apps`, [docsBot]);
    await type(`Name`, `Docs bot`);
    await press(button(`Add role`));
    expect(document.body.textContent).toContain(`You already have a role called docs-bot`);
    expect(save).not.toHaveBeenCalled();
});

it(`keeps the rest of a card when it is renamed from the tree`, async () => {
    await open(`docs`, [docsBot]);
    await press(button(`Docs bot, `));
    (await type(`Name`, `Docs crew`)).dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    expect(await saved()).toEqual({ ...docsBot, label: `Docs crew` });
});

it(`points an existing role at this folder, saying where it moves from and keeping everything else about it`, async () => {
    await open(`knowledge`, [docsBot, { id: `free-agent`, capabilities: [] }]);
    await press(button(`Use one I already have`));
    await press(labelled(`Start free-agent here`));
    expect(document.body.textContent).not.toContain(`This moves it`);
    await press(labelled(`Start Docs bot here`));
    expect(document.body.textContent).toContain(`This moves it`);
    await press(button(`Start here`));
    expect(await saved()).toEqual({ ...docsBot, workspace: { startIn: `knowledge` } });
});

// A subfolder's card doesn't count as starting here, and neither does a role with no `startIn`.
it(`lists the roles starting in exactly this folder, and offers only the others for reuse`, async () => {
    await open(`docs`, [docsBot, { id: `deep`, capabilities: [], workspace: { startIn: `docs/web` } }, { id: `nowhere`, capabilities: [] }]);
    expect([`Docs bot, `, `deep, `, `nowhere, `].map((name) => button(name) !== undefined)).toEqual([true, false, false]);
    await press(button(`Use one I already have`));
    expect([`Docs bot`, `deep`, `nowhere`].map((name) => labelled(`Start ${name} here`) !== null)).toEqual([false, true, true]);
});
