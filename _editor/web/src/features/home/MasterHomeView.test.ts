// What Home's bare address shows on a desktop: the sandbox that is open, or, with several and none of them open, the
// question which one to open.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { installI18n } from "@intentic/ui/i18n";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { sandboxSummary } from "../../testing/sandboxSummary";

const stub = (attribute: string) => ({ default: defineComponent({ render: () => h(`div`, { [attribute]: `` }) }) });
jest.doMock(`./HomeChat.vue`, () => stub(`data-home-chat`));
jest.doMock(`./HomeSandboxes.vue`, () => stub(`data-home-sandboxes`));
jest.doMock(`./HomeProcess.vue`, () => stub(`data-home-process`));
jest.doMock(`./newSandbox/HomeNewSandbox.vue`, () => stub(`data-home-new`));
jest.doMock(`./newSandbox/newSandbox`, () => ({ newSandbox: ref(undefined), newSandboxPageShown: () => false }));
const activeSandboxId = ref<string | undefined>();
const sandboxes = ref<SandboxSummary[]>([]);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes, activeSandboxId }) }));
jest.doMock(`../../models/home/useSandboxPresence`, () => ({
    useSandboxPresence: () => ref(new Map([[`work`, { id: `work`, presence: `awake`, needsYou: 2 }]])),
}));
jest.doMock(`../../models/sandbox/sandboxScreen`, () => ({ homeEntryPath: (id: string) => `/home/${id}` }));
const signInAsk = ref<object | undefined>();
jest.doMock(`../auth/signInDialog`, () => ({ signInAsk }));
const { assistantLivesIn, leaveAssistantUnsaid } = await import(`../../models/home/assistantSandbox`);
const { default: MasterHomeView } = await import(`./MasterHomeView.vue`);

const ran = (id: string, name = id): SandboxSummary => sandboxSummary({ id, name, lastSeenAt: `2026-12-27T00:00:00.000Z` });

let app: App | undefined;
const mount = async () => {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/home/:sandbox?`, name: `home`, component: defineComponent({ render: () => null }) }],
    });
    await router.push(`/home`);
    const place = document.createElement(`div`);
    app = createApp(MasterHomeView);
    installI18n(app);
    app.use(router).mount(place);
    await nextTick();
    return { place, router, at: () => router.currentRoute.value.path };
};
const settled = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
    activeSandboxId.value = undefined;
    sandboxes.value = [];
    signInAsk.value = undefined;
    leaveAssistantUnsaid();
});
afterEach(() => {
    app?.unmount();
    app = undefined;
});

it(`asks which of several to open where none is, and opens the one pressed`, async () => {
    sandboxes.value = [ran(`oldest`, `Oldest`), ran(`work`, `Work`), sandboxSummary({ id: `setup` })];
    const { place, at } = await mount();
    const plates = [...place.querySelectorAll<HTMLElement>(`[data-home-pick] button`)];
    // Each behind the letter its logo is drawn with.
    expect(plates.map((plate) => plate.textContent?.replaceAll(/\s+/gu, ` `).trim())).toEqual([`OOldest`, `WWork2 need you`]);
    expect(place.querySelector(`[data-home-chat]`)).toBeNull();
    expect(at()).toBe(`/home`);
    plates[1]?.click();
    await settled();
    expect(at()).toBe(`/home/work`);
});

it(`goes to the sandbox that is open`, async () => {
    sandboxes.value = [ran(`oldest`), ran(`work`)];
    activeSandboxId.value = `work`;
    const { at } = await mount();
    await settled();
    expect(at()).toBe(`/home/work`);
});

it(`goes to the sandbox the reader's assistant lives in, whichever was open last`, async () => {
    const at = (id: string): SandboxSummary => ({ ...ran(id), daemonUrl: `https://${id}.intentic.app` });
    sandboxes.value = [at(`mine`), at(`work`)];
    activeSandboxId.value = `work`;
    assistantLivesIn(`mine`);
    const { router } = await mount();
    await settled();
    expect(router.currentRoute.value.path).toBe(`/home/mine`);
});

it(`goes nowhere behind a sign-in, which says where it leads`, async () => {
    sandboxes.value = [ran(`oldest`), ran(`work`)];
    activeSandboxId.value = `work`;
    signInAsk.value = {};
    const { at } = await mount();
    await settled();
    expect(at()).toBe(`/home`);
    signInAsk.value = undefined;
    await settled();
    expect(at()).toBe(`/home/work`);
});

it(`has the first run where there is nothing to open`, async () => {
    const { place } = await mount();
    expect(place.querySelector(`[data-home-chat]`)).not.toBeNull();
    expect(place.querySelector(`[data-home-pick]`)).toBeNull();
});
