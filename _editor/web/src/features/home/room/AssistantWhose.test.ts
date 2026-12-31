// Who is talked to on Intentic OS's desktop: another of the person's sandboxes can be, and the pick stays.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { installI18n } from "@intentic/ui/i18n";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { sandboxSummary } from "../../../testing/sandboxSummary";

const sandboxes = ref<SandboxSummary[]>([]);
const activeSandboxId = ref(`own`);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ sandboxes, activeSandboxId, active: ref({ id: `own`, name: `This PC` }) }),
}));
jest.doMock(`../../chat/panel/pane/HomeDoor.vue`, () => ({ default: defineComponent({ render: () => h(`i`, { "data-door": `` }) }) }));
const { desktopAssistant } = await import(`../../../models/home/desktopAssistant`);
const { default: AssistantWhose } = await import(`./AssistantWhose.vue`);

const ran = (id: string, name: string): SandboxSummary => sandboxSummary({ id, name, lastSeenAt: `2026-12-27T00:00:00.000Z` });

let app: App | undefined;
const mount = async () => {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/s/:sandbox/floating/assistant`, component: defineComponent({ render: () => null }) }],
    });
    await router.push(`/s/own/floating/assistant`);
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp(AssistantWhose);
    installI18n(app);
    app.use(router).mount(place);
    await nextTick();
    return { place, at: () => router.currentRoute.value.path };
};

beforeEach(() => {
    desktopAssistant.value = undefined;
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
});

it(`has the way inside alone where there is one sandbox`, async () => {
    sandboxes.value = [ran(`own`, `This PC`)];
    const { place } = await mount();
    expect([place.querySelector(`[data-assistant-whose]`), place.querySelector(`[data-door]`) === null]).toEqual([null, false]);
});

it(`goes to the one picked, and keeps that for the next time`, async () => {
    sandboxes.value = [ran(`own`, `This PC`), ran(`work`, `Work`)];
    const { place, at } = await mount();
    const button = place.querySelector<HTMLElement>(`[data-assistant-whose]`);
    expect(button?.textContent?.trim()).toBe(`This PC`);
    button?.click();
    await nextTick();
    await nextTick();
    const rows = [...document.querySelectorAll<HTMLElement>(`[role=menuitemradio]`)];
    expect(rows.map((row) => row.getAttribute(`aria-checked`))).toEqual([`true`, `false`]);
    rows[1]?.click();
    await new Promise((resolve) => setTimeout(resolve));
    expect([at(), desktopAssistant.value]).toEqual([`/s/work/floating/assistant`, `work`]);
});
