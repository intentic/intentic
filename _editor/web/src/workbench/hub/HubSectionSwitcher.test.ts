//
// A NARROW PANE'S SECTION SWITCHER: the open section named on one control, the rail's index opening from it. Rendered,
// because what it promises is render-time: the control wears the open row's name and chip, news behind the rows it
// folds away reaches its corner, and a pick from the index goes where the rail's row would and puts the index away.
import "@intentic/testing/dom";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp, h, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { HubTab } from "./hubNav";
import HubSectionSwitcher from "./HubSectionSwitcher.vue";

const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: `/settings/:tab?`, name: `settings`, component: { render: () => undefined } }],
});

const OVERVIEW: HubTab = { slug: `overview`, label: `Overview`, icon: `info-circle` };
const SECRETS: HubTab = { slug: `secrets`, label: `Secrets`, icon: `key`, badge: { count: 1 } };
const MODELS: HubTab = { slug: `models`, label: `Models`, icon: `bolt` };

let app: App | undefined;

const mount = async (active: HubTab, rows: readonly HubTab[] = [OVERVIEW, SECRETS, MODELS]): Promise<HTMLElement> => {
    await router.push(`/settings/${active.slug}`);
    await router.isReady();
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({
        setup: () => () =>
            h(HubSectionSwitcher, {
                groups: [{ key: `box`, label: `This box`, items: rows }],
                active,
                linkTo: (row: HubTab) => ({ name: `settings`, params: { tab: row.slug } }),
            }),
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.mount(el);
    await nextTick();
    return el;
};

const trigger = (el: HTMLElement): HTMLButtonElement => el.querySelector<HTMLButtonElement>(`button[aria-haspopup]`)!;
const index = (): HTMLElement | null => document.body.querySelector(`[role="dialog"] nav`);
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};

afterEach(async () => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    await router.push(`/settings`);
});

it(`names the open section, with its own chip, and keeps the index shut`, async () => {
    const el = await mount(SECRETS);
    expect(trigger(el).textContent).toContain(`Secrets`);
    expect(trigger(el).textContent).toContain(`1`);
    expect(trigger(el).getAttribute(`aria-expanded`)).toBe(`false`);
    expect(index()).toBeNull();
});

it(`tells the reader when a section it folds away has news`, async () => {
    const el = await mount(OVERVIEW);
    expect(trigger(el).textContent).toContain(`News elsewhere`);
});

it(`says nothing more when the only news is the open section's own`, async () => {
    const el = await mount(SECRETS);
    expect(trigger(el).textContent).not.toContain(`News elsewhere`);
});

it(`opens the rail's index, every row linked where the rail links it`, async () => {
    const el = await mount(OVERVIEW);
    trigger(el).click();
    await nextTick();
    expect(trigger(el).getAttribute(`aria-expanded`)).toBe(`true`);
    const links = [...(index()?.querySelectorAll(`a`) ?? [])].map((link) => link.getAttribute(`href`));
    expect(links).toEqual([`/settings/overview`, `/settings/secrets`, `/settings/models`]);
    expect([...document.body.querySelectorAll(`[aria-current="true"]`)].map((row) => row.textContent?.trim())).toEqual([`Overview`]);
});

it(`goes to a picked section and puts the index away`, async () => {
    const el = await mount(OVERVIEW);
    trigger(el).click();
    await nextTick();
    index()?.querySelector<HTMLAnchorElement>(`a[href="/settings/models"]`)?.click();
    await settle();
    expect(router.currentRoute.value.path).toBe(`/settings/models`);
    expect(index()).toBeNull();
});
