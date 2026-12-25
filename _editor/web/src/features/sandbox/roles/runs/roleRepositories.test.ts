// A role's checkout on its Runs on tab: one row that says the answer, and the picker it opens, where each repository is
// ticked beside what it weighs. Nothing is measured until that picker opens, and the Disk card's link lands on the row.
import "@intentic/testing/dom";
import * as uiOriginal from "@intentic/ui";
import { installI18n } from "@intentic/ui/i18n";
import PrimeVue from "primevue/config";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { mounting } from "../../../../testing/mounting";

const draw = mounting();

const repos = ref<string[]>([]);
const known = ref(true);
jest.doMock(`../../../../models/workspace/tree/useRepos`, () => ({ useRepos: () => ({ all: repos, known }) }));

const measured = jest.fn();
jest.doMock(`../../../../client/sandbox/useSandboxQuery`, () => ({
    useSandboxQuery: () => {
        measured();
        const sizes = { root: 1024 ** 2, api: 1024 ** 2, docs: 1024 ** 2, video: 4 * 1024 ** 3 };
        return { query: { data: computed(() => ({ repositoryCheckouts: Object.entries(sizes).map(([repo, bytes]) => ({ repo, bytes })) })) } };
    },
}));
jest.doMock(`../../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip: ref(true) }) }));

// The panel's frame measures its anchor and shuts on a zero-size one, which every element in this DOM is; it just draws
// its slot while open.
jest.doMock(`@intentic/ui`, () => ({
    ...uiOriginal,
    ResponsiveOverlay: defineComponent({
        props: { modelValue: Boolean, anchor: Object, header: String, side: String, cross: String },
        emits: [`update:modelValue`],
        setup(props, { slots }) {
            return () => (props.modelValue ? h(`div`, { class: `picker` }, slots[`default`]?.()) : null);
        },
    }),
}));

const { default: RoleRepositories } = await import("./RoleRepositories.vue");

const mount = async (carried: string[] | undefined, address = `/`): Promise<{ host: HTMLElement; stored: () => string[] | undefined }> => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/`, component: defineComponent({ render: () => h(`div`) }) }] });
    await router.push(address);
    const answer = ref(carried);
    const Page = defineComponent({
        setup: () => () => h(RoleRepositories, { modelValue: answer.value, "onUpdate:modelValue": (next: string[] | undefined) => (answer.value = next) }),
    });
    const host = draw(Page, {}, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(router), installI18n] });
    await nextTick();
    return { host, stored: () => answer.value };
};
const press = async (host: HTMLElement): Promise<void> => {
    host.querySelector<HTMLButtonElement>(`button[aria-haspopup="dialog"]`)!.click();
    await nextTick();
};
const line = (name: string): HTMLLabelElement =>
    [...document.querySelectorAll<HTMLLabelElement>(`.picker label`)].find((label) => label.querySelector(`[data-select-title]`)?.textContent === name)!;
const tick = async (name: string): Promise<void> => {
    line(name).querySelector<HTMLInputElement>(`input`)!.click();
    await nextTick();
};

beforeEach(() => {
    repos.value = [`api`, `docs`, `video`];
    known.value = true;
    measured.mockClear();
});

it(`says every repository, and measures nothing until the picker opens`, async () => {
    const { host } = await mount(undefined);
    expect(host.textContent).toContain(`Every repository`);
    expect(host.textContent).toContain(`3 now, and any added later`);
    expect(measured).not.toHaveBeenCalled();
    await press(host);
    expect(measured).toHaveBeenCalledTimes(1);
});

it(`leaves one out, draws it dimmed on the row, and is every repository again once it is put back`, async () => {
    const { host, stored } = await mount(undefined);
    await press(host);
    await tick(`video`);
    expect(stored()).toEqual([`api`, `docs`]);
    expect(host.textContent).toContain(`2 of 3 repositories`);
    expect(host.querySelector(`[data-grant="video"]`)?.getAttribute(`data-on`)).toBe(`false`);
    await tick(`video`);
    expect(stored()).toBeUndefined();
    expect(host.querySelector(`[data-grant]`)).toBeNull();
});

it(`says what each conversation's copy comes to, moving with each tick, and flags a large checkout`, async () => {
    const { host } = await mount(undefined);
    await press(host);
    const cost = (): string => document.querySelector(`.picker [role="status"]`)?.textContent?.trim() ?? ``;
    expect(cost()).toBe(`About 4.0 GB for each conversation`);
    expect(line(`video`).querySelector(`.text-warning`)?.textContent).toContain(`4.0 GB`);
    expect(line(`api`).querySelector(`.text-warning`)).toBeNull();
    await tick(`video`);
    expect(cost()).toBe(`About 3.0 MB for each conversation`);
});

it(`stores no repository as an empty list, told apart from every one`, async () => {
    const { host, stored } = await mount(undefined);
    await press(host);
    await tick(`Every repository`);
    expect(stored()).toEqual([]);
    expect(host.textContent).toContain(`No repositories`);
    expect(host.textContent).toContain(`Only the workspace itself`);
});

it(`finds one by name once the list is long, and says when none matches`, async () => {
    repos.value = Array.from({ length: 20 }, (_, at) => `service-${at}`);
    const { host } = await mount(undefined);
    await press(host);
    const field = document.querySelector<HTMLInputElement>(`.picker input:not([type="checkbox"])`)!;
    const type = async (words: string): Promise<void> => {
        field.value = words;
        field.dispatchEvent(new Event(`input`, { bubbles: true }));
        await nextTick();
    };
    await type(`SERVICE-1`);
    expect(document.querySelectorAll(`.picker label`)).toHaveLength(11);
    await type(`nothing like it`);
    expect(document.querySelectorAll(`.picker label`)).toHaveLength(0);
    expect(document.querySelector(`.picker`)?.textContent).toContain(`No matches`);
});

it(`says a workspace with none that later ones are in, and nothing while the list is still being read`, async () => {
    repos.value = [];
    expect((await mount(undefined)).host.textContent).toContain(`None yet, but any added later`);
    known.value = false;
    expect((await mount(undefined)).host.textContent).not.toContain(`None yet`);
});

it(`names the ones a role carries while the list is still being read, never that it has none`, async () => {
    repos.value = [];
    known.value = false;
    const { host } = await mount([`api`]);
    expect(host.textContent).toContain(`Only these repositories`);
    expect(host.querySelector(`[data-grant="api"]`)?.getAttribute(`data-on`)).toBe(`true`);
    expect(host.querySelector<HTMLButtonElement>(`button[aria-haspopup="dialog"]`)?.disabled).toBe(true);
});

it(`brings the row into view for the Disk card's link, and stays put for any other visit`, async () => {
    const scrolled = jest.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrolled;
    try {
        await mount(undefined);
        expect(scrolled).not.toHaveBeenCalled();
        await mount(undefined, `/?repositories=true`);
        expect(scrolled).toHaveBeenCalledTimes(1);
    } finally {
        HTMLElement.prototype.scrollIntoView = original;
    }
});
