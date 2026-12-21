// Activity's parts by who reads it and what is switched on: the extension's turns, then the judge's and the shield's
// records, which stay when the extension is off, and which a member below maintainer never sees. Each record is a chunk
// of its own (lazySection.ts), so it lands a tick after the tabs. The audit trail was its last part until 2026-12-20; a
// link naming it here goes on to its own page.
// jsdom: mounts the component tree and reads rendered DOM.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { type App, computed, createApp, defineComponent, h, ref } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { IconStub } from "@intentic/ui/testing";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";

const canShip = ref(true);
const hiddenAgent = ref(false);
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip: computed(() => canShip.value) }) }));
jest.doMock(`../../organisations/useOrgPolicy`, () => ({
    useOrgPolicy: () => ({ modeOf: (slug: string) => (hiddenAgent.value && slug !== `activity` ? `hidden` : `open`) }),
}));

const stub = (name: string) => ({ default: defineComponent({ render: () => h(`section`, { "data-part": name }) }) });
jest.doMock(`../guardrails/AgentSafetyLog.vue`, () => stub(`commands`));
jest.doMock(`../privacy-shield/PrivacyShieldRecord.vue`, () => stub(`personal`));

const { activeSandboxId } = await import("../../../app/storage/activeSandbox");
const { default: SandboxActivity } = await import("./SandboxActivity.vue");

// The sandbox the page is in, whose settings its links open.
const BOX = `a1b2c3d4e5f6`;
const settingsAt = (tab: string): string => insidePath(BOX, page.sandboxSettings(tab));

let app: App | undefined;
// The hub hands the extension's view in as the `turns` slot; a section stands in for it here.
const mount = async (query: Record<string, string> = {}, { turns }: { turns: boolean } = { turns: true }): Promise<{ el: HTMLElement; router: Router }> => {
    activeSandboxId.value = BOX;
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/s/:sandbox/settings/:tab?`, meta: { frame: `inside`, page: `sandboxSettings` }, component: defineComponent({ render: () => h(`div`) }) }],
    });
    await router.push(insidePath(BOX, page.sandboxSettings(`activity`, { query })));
    await router.isReady();
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxActivity, { turns }, { turns: () => h(`section`, { "data-part": `turns` }) }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.mount(el);
    return { el, router };
};

const shown = (el: HTMLElement): string[] => [...el.querySelectorAll(`[data-part]`)].map((node) => node.getAttribute(`data-part`)!);
// The page's parts, not its Simple | Advanced switch (drawn here by the page itself, as no hub holds it).
const tabs = (el: HTMLElement): string[] =>
    [...el.querySelectorAll(`button[role="tab"]`)].filter((button) => button.closest(`[data-detail-switch]`) === null).map((button) => button.textContent?.trim() ?? ``);
const detailSwitch = (el: HTMLElement, level: `Simple` | `Advanced`): HTMLButtonElement | undefined =>
    [...el.querySelectorAll<HTMLButtonElement>(`[data-detail-switch] button`)].find((button) => button.textContent?.trim() === level);

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    canShip.value = true;
    hiddenAgent.value = false;
});

// Simple is the turns alone; Advanced puts the records beside them.
it(`opens on the turns alone, and Advanced puts the records beside them`, async () => {
    const { el } = await mount();
    expect(shown(el)).toEqual([`turns`]);
    expect(tabs(el)).toEqual([]);
    detailSwitch(el, `Advanced`)?.click();
    await waitFor(() => expect(tabs(el)).toEqual([`Turns`, `Commands checked`, `Personal data`]));
    expect(shown(el)).toEqual([`turns`]);
    // The level is this browser's, kept across the cases below: put back.
    detailSwitch(el, `Simple`)?.click();
    await waitFor(() => expect(tabs(el)).toEqual([]));
});

// The audit log was Activity's last part from 2026-10-17 to 2026-12-20: a link from then lands on its own page in
// Records, with whatever else it named.
it(`sends a link to the audit trail's old part on to its own page`, async () => {
    const { router } = await mount({ section: `audit`, who: `ada` });
    await waitFor(() => expect(router.currentRoute.value.fullPath).toBe(insidePath(BOX, page.sandboxSettings(`audit`, { query: { who: `ada` } }))));
});

it(`opens the record a settings page linked to, with the way back to those settings`, async () => {
    const { el } = await mount({ section: `commands` });
    await waitFor(() => expect(shown(el)).toEqual([`commands`]));
    expect(el.querySelector(`a[href="${settingsAt(`guardrails`)}"]`)).not.toBeNull();

    app?.unmount();
    document.body.innerHTML = ``;
    const { el: personal } = await mount({ section: `personal` });
    await waitFor(() => expect(shown(personal)).toEqual([`personal`]));
    expect(personal.querySelector(`a[href="${settingsAt(`privacy-shield`)}"]`)).not.toBeNull();
});

it(`keeps every record when the extension is switched off, and says where the turns went`, async () => {
    const { el } = await mount({ section: `commands` }, { turns: false });
    await waitFor(() => expect(shown(el)).toEqual([`commands`]));
    expect(tabs(el)).toEqual([`Turns`, `Commands checked`, `Personal data`]);
    (el.querySelectorAll<HTMLButtonElement>(`button[role="tab"]`)[0])?.click();
    await waitFor(() => expect(el.querySelector(`a[href="${settingsAt(`extensions`)}"]`)).not.toBeNull());
});

it(`shows a member their turns alone, with no strip to pick from and no switch that would add nothing`, async () => {
    canShip.value = false;
    const { el } = await mount({ section: `commands` });
    expect(shown(el)).toEqual([`turns`]);
    expect(tabs(el)).toEqual([]);
    expect(el.querySelector(`[data-detail-switch]`)).toBeNull();
});

// With both settings pages hidden, Advanced would add nothing: no tabs, and no switch.
it(`leaves out the records whose pages an organisation hides`, async () => {
    hiddenAgent.value = true;
    const { el } = await mount({ section: `commands` });
    expect(shown(el)).toEqual([`turns`]);
    expect(tabs(el)).toEqual([]);
    expect(el.querySelector(`[data-detail-switch]`)).toBeNull();
});
