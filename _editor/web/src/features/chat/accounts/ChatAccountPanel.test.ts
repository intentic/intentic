// The line above the composer when this chat has nothing to send with: who it names, the one way on it offers, and what
// a pick from it does to a turn still running.
import "@intentic/testing/dom";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { type App, createApp, h, nextTick, ref, shallowRef } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as vueRouterOriginal from "vue-router";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import * as providerCatalogOriginal from "../../../models/providers/providerCatalog";
import * as providerAccountsOriginal from "../../../models/providers/providerAccounts";
import * as aiReachOriginal from "../../../models/providers/aiReach";

const connected = ref(false);
// The two reads `accessKnown` needs, mocked at their source so `accessKnown` itself runs unmocked.
const accountsLoaded = ref(true);
const endpointsLoaded = ref(true);
jest.doMock(`../../../models/providers/providerAccounts`, () => ({ ...providerAccountsOriginal, accountsLoaded }));
jest.doMock(`../../../models/providers/providerCatalog`, () => ({ ...providerCatalogOriginal, endpointsLoaded }));
// Connecting is a maintainer's.
const canShip = ref(true);
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip }) }));
// The providers the reader may not run (Access ▸ People, aiReach.ts), named outright rather than built from a roster.
const withheld = ref<readonly string[]>([]);
jest.doMock(`../../../models/providers/aiReach`, () => ({ ...aiReachOriginal, providerWithheld: (target: string) => withheld.value.includes(target) }));

const liveSignIn = ref<{ kind: `native`; provider: AgentProvider } | undefined>(undefined);
jest.doMock(`../../../models/conversations/run/useChat`, () => ({
    useChat: () => ({ liveSignIn, cancelSignIn: jest.fn(), signInFailure: ref(undefined), dismissSignInFailure: jest.fn() }),
}));

// The pane's conversation as a pick reaches it (paneModelPick.ts): its selection, and the stream a provider switch waits on.
const provider = ref<AgentProvider>(`claude`);
const apply = jest.fn();
const streaming = ref(false);
const conversation = shallowRef({ selection: { provider, apply }, turn: { streaming, unspent: ref(false) } });
// A turn live here that a Stop ends, and the Stop itself, which ends this window's stream as the real one does.
const turnStoppable = ref(false);
const stop = jest.fn(() => {
    streaming.value = false;
    turnStoppable.value = false;
});
jest.doMock(`../../../models/conversations/panel/useChat-view`, () => ({
    usePaneView: () => ({ connected, provider, conversation, turnStoppable, stop, harness: ref(`claude-code`), model: ref(`claude-opus-4-6`) }),
}));
jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, useRouter: () => ({ push: jest.fn() }) as never, RouterLink: RouterLinkStub as never }));

const { settleModelPick } = await import("../../../models/conversations/accounts/hostModelPicker");
const { endpointProviders } = await import("../../../models/providers/providerCatalog");
// The stored pick itself, unmocked: whether a vendor may be named at all is exactly "did the owner name one".
const { turnDefaults } = await import("../../../models/conversations/run/turnDefaults");
const { default: ChatAccountPanel } = await import("./ChatAccountPanel.vue");

const OTHER = [{ id: `openrouter`, label: `OpenRouter`, kind: `endpoint` as const }];

let app: App | undefined;
let element: HTMLElement;
const mount = (): void => {
    element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(ChatAccountPanel) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
};
const press = (label: string): HTMLButtonElement | undefined => [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(label));
const links = (): (string | null)[] => [...element.querySelectorAll(`a`)].map((link) => link.getAttribute(`href`));

beforeEach(() => {
    // The sandbox a link is made in while no route names one (lib/routes/links.ts `here`).
    activeSandboxId.value = `sbx-1`;
    withheld.value = [];
    provider.value = `claude`;
    // A sandbox nobody has chosen a model in, which is what a first run is.
    turnDefaults.provider.value = undefined;
    endpointProviders.value = [];
    canShip.value = true;
    apply.mockClear();
    stop.mockClear();
    streaming.value = false;
    turnStoppable.value = false;
    settleModelPick(undefined);
});

afterEach(() => {
    app?.unmount();
    document.body.innerHTML = ``;
});

// The reported bug: a brand-new sandbox told its owner that Claude was missing, over a chat sitting on the app's own
// floor provider, which nobody chose. Accounts resolve in one hop and endpoints in several, so nothing is claimed between.
it(`waits for both reads, then names a vendor only where the owner chose one, and points back at a sign-in under way`, async () => {
    accountsLoaded.value = false;
    endpointsLoaded.value = false;
    mount();
    accountsLoaded.value = true;
    await nextTick();
    expect(element.textContent).toBe(``);

    endpointsLoaded.value = true;
    await nextTick();
    expect(element.textContent).not.toContain(`Claude`);
    expect(links()).toEqual([`/s/sbx-1/settings/models`]);

    turnDefaults.provider.value = `claude`;
    await nextTick();
    expect(element.textContent).toContain(`Claude isn't connected`);
    expect(links()).toEqual([`/s/sbx-1/settings/models?open=claude`]);

    liveSignIn.value = { kind: `native`, provider: `claude` };
    await nextTick();
    expect(element.textContent).not.toContain(`isn't connected`);
    expect(links()).toEqual([`/s/sbx-1/settings/models`]);
    liveSignIn.value = undefined;

    connected.value = true;
    await nextTick();
    expect(element.textContent).toBe(``);
    connected.value = false;
});

// The daemon refuses anyone else's sign-in, so a reader below maintainer is offered no door that opens on nothing; a
// model withheld from the reader is connected, so Connect is no way on either.
it(`offers Connect to nobody who may not connect, nor for a model that is only not shared`, () => {
    canShip.value = false;
    mount();
    expect(links()).toEqual([]);
    app?.unmount();

    canShip.value = true;
    withheld.value = [`claude`, `openrouter`];
    endpointProviders.value = OTHER;
    mount();
    expect(links()).toEqual([]);
    expect(press(`Ask for access`)).toBeInstanceOf(HTMLButtonElement);
});

const pickGemini = async (label: string): Promise<void> => {
    press(label)!.click();
    await nextTick();
    settleModelPick({ provider: `gemini`, model: `gemini-3-pro`, label: `Gemini 3 Pro` });
    await nextTick();
    await nextTick();
};
const GEMINI = { kind: `selectModel`, pick: { provider: `gemini`, value: `gemini-3-pro` } };

// The reported dead end (2026-11-06): the key a chat ran on was removed while its turn sat in a long wait, and a pick
// onto another provider is refused while it streams, so every pick did nothing for as long as it ran.
it(`stops a turn still running on a provider that is gone, then applies the pick`, async () => {
    endpointProviders.value = OTHER;
    provider.value = `endpoint/anthropic`;
    streaming.value = true;
    turnStoppable.value = true;
    mount();

    await pickGemini(`Stop and switch model`);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(GEMINI);
});

it(`holds a pick onto another provider until a running turn ends, rather than dropping it`, async () => {
    endpointProviders.value = OTHER;
    withheld.value = [`claude`];
    streaming.value = true;
    mount();

    await pickGemini(`Choose another model`);
    expect(apply).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();

    streaming.value = false;
    await nextTick();
    expect(apply).toHaveBeenCalledWith(GEMINI);
});
