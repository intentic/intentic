// What Home shows when the selected sandbox's home conversation cannot open. A sandbox from before home conversations
// (its hello lists no `agents.home`) gets the update and the way inside, never a failure whose Retry could not mend it;
// one older than this app supports gets the workspace's own too-old page; any other failure says why.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { HomeConversation } from "@intentic/sandbox-contract/schemas/agents-list";
import { installI18n } from "@intentic/ui/i18n";
import { type App, computed, createApp, defineComponent, h, nextTick, ref, shallowRef } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";

const stub = (attribute: string) => ({ default: defineComponent({ render: () => h(`div`, { [attribute]: `` }) }) });
jest.doMock(`./HomeChatSlot.vue`, () => stub(`data-home-slot`));
jest.doMock(`./HomeDetour.vue`, () => stub(`data-home-detour`));
jest.doMock(`./HomeNoSandbox.vue`, () => stub(`data-home-none`));
jest.doMock(`./room/HomeRoom.vue`, () => stub(`data-home-room`));
jest.doMock(`./room/HomeTalkBack.vue`, () => stub(`data-home-back`));
jest.doMock(`../chat/panel/ChatPane.vue`, () => stub(`data-chat-pane`));
jest.doMock(`../sandbox/gates/SandboxConnecting.vue`, () => stub(`data-connecting`));
jest.doMock(`../sandbox/gates/SandboxTooOld.vue`, () => stub(`data-too-old`));
// The notice has its own place in the app; here it only has to be there, saying what Home goes without.
jest.doMock(`../../parts/sandbox/SandboxOutdatedNotice.vue`, () => ({
    default: defineComponent({ props: { missing: { type: String, required: true } }, setup: (props) => () => h(`div`, { "data-outdated": `` }, props.missing) }),
}));

const box = { id: `box-1`, name: `workspace`, lastSeenAt: `2026-10-27T00:00:00Z`, tier: `owner` };
const sandboxes = ref([box]);
const activeSandboxId = ref<string | undefined>(box.id);
const reachable = ref(true);
const connection = ref<{ failure?: { kind: string } }>({});
jest.doMock(`../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ sandboxes, activeSandboxId, reachable, connection, active: computed(() => box) }),
}));
const home = jest.fn<(sandboxId: string) => Promise<HomeConversation>>();
// The home an earlier visit left behind.
const known = shallowRef<{ conversationId: string } | undefined>();
const homeTalking = shallowRef<{ conversationId: string } | undefined>();
jest.doMock(`../../models/home/homeChat`, () => ({
    homeConversation: shallowRef(),
    homeShownFor: shallowRef(),
    homeTalking,
    askHome: home,
    knownHome: () => known.value,
    workConversationFor: async (sandboxId: string, talk: { conversationId: string; sandboxId?: string }) => ({ conversationId: `${talk.sandboxId ?? sandboxId}/${talk.conversationId}` }),
    homeConversationFor: (_sandboxId: string, answer: { conversationId: string }) => ({ conversationId: answer.conversationId }),
}));
jest.doMock(`../../models/fleet/useAgents-registry`, () => ({ registry: ref([]) }));
jest.doMock(`../../client/sandbox/useTier`, () => ({ useTier: () => ({ canLandHome: computed(() => true) }) }));
jest.doMock(`../../models/sandbox/sandboxScreen`, () => ({ sandboxEntryPath: (id: string) => `/agents?in=${id}` }));

const { setDaemonRoutes } = await import("../../client/sandbox/useDaemonRoutes");
const { setDaemonVersion } = await import("../../client/sandbox/daemon/useDaemonVersion");
const { homeBesideTabs } = await import("../../models/conversations/tabs/openChats");
const { default: HomeChat } = await import("./HomeChat.vue");

let app: App | undefined;
let router: ReturnType<typeof createRouter>;
// A rejected call, the watch it settles, and a router push each take turns of their own; a macrotask covers all three.
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};
const mount = async (address = `/home`): Promise<HTMLElement> => {
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:path(.*)*`, component: defineComponent({ render: () => null }) }] });
    await router.push(address);
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(HomeChat) });
    app.use(router);
    installI18n(app);
    app.mount(el);
    await settle();
    return el;
};

beforeEach(() => {
    resetSandboxScope();
    reachable.value = true;
    activeSandboxId.value = box.id;
    setDaemonVersion(undefined);
    setDaemonRoutes(undefined);
    home.mockReset();
    known.value = undefined;
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

const press = async (el: HTMLElement, label: string): Promise<void> => {
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(label))?.click();
    await settle();
};

it(`turns a failed call to the update and the way inside once the hello says the sandbox is from before home conversations`, async () => {
    home.mockRejectedValue(Object.assign(new Error(`Not Found`), { status: 404 }));
    const el = await mount();
    expect(el.textContent).toContain(`Could not open your assistant.`);
    setDaemonRoutes([`agents.list`]);
    await settle();
    expect(el.querySelector(`[data-outdated]`)).not.toBeNull();
    expect(el.textContent).not.toContain(`Could not open your assistant.`);
    await press(el, `Open workspace`);
    expect(router.currentRoute.value.fullPath).toBe(`/agents?in=${box.id}`);
});

it.each([
    [`says it needs the update, for one without the route`, undefined, `[data-outdated]`],
    [`stands the workspace's own too-old page in front of one below the floor`, `1.200.0:1`, `[data-too-old]`],
])(`asks an old sandbox nothing: %s`, async (_name, version, shown) => {
    setDaemonVersion(version);
    setDaemonRoutes([`agents.list`]);
    const el = await mount();
    expect(el.querySelector(shown)).not.toBeNull();
    expect(home).not.toHaveBeenCalled();
});

it(`says why any other failure happened, and opens the room on a Retry that answers`, async () => {
    setDaemonRoutes([`agents.home`]);
    home.mockRejectedValueOnce(new Error(`sign in as a member to open yours`));
    home.mockResolvedValueOnce({ conversationId: `home-abc`, lands: `itself` });
    const el = await mount();
    expect(el.textContent).toContain(`sign in as a member to open yours`);
    await press(el, `Try again`);
    expect(el.querySelector(`[data-home-room]`)).not.toBeNull();
});

it(`counts its chat among the open ones while it is on screen, so a model connected there reaches it`, async () => {
    setDaemonRoutes([`agents.home`]);
    home.mockResolvedValue({ conversationId: `home-abc`, lands: `itself` });
    await mount();
    expect(homeBesideTabs.value).toMatchObject({ conversationId: `home-abc` });
    app?.unmount();
    app = undefined;
    expect(homeBesideTabs.value).toBeUndefined();
});

it(`opens on the room it already knows, with no wait drawn over it, while it asks again`, async () => {
    setDaemonRoutes([`agents.home`]);
    home.mockReturnValue(new Promise(() => undefined));
    const waits = await mount();
    expect([`[data-connecting]`, `[data-home-room]`].map((part) => waits.querySelector(part) !== null)).toEqual([true, false]);
    app?.unmount();
    known.value = { conversationId: `home-abc` };
    const opens = await mount();
    expect([`[data-connecting]`, `[data-home-room]`].map((part) => opens.querySelector(part) !== null)).toEqual([false, true]);
    expect(home).toHaveBeenCalledTimes(2);
});

it.each([
    [`the assistant's own`, `/home?talk`, `home-abc`],
    [`one at work in this sandbox`, `/home?talk=agent-1`, `box-1/agent-1`],
    [`one at work in another sandbox`, `/home?talk=box-2~agent-1`, `box-2/agent-1`],
])(`shows a conversation whole in the room's place: %s`, async (_name, address, shown) => {
    setDaemonRoutes([`agents.home`]);
    home.mockResolvedValueOnce({ conversationId: `home-abc`, lands: `itself` });
    const el = await mount(address);
    expect(homeTalking.value?.conversationId).toBe(shown);
    expect([`room`, `slot`, `back`].map((part) => el.querySelector(`[data-home-${part}]`) !== null)).toEqual([false, true, true]);
    await router.push(`/home`);
    await settle();
    expect([homeTalking.value, el.querySelector(`[data-home-room]`) !== null]).toEqual([undefined, true]);
});
