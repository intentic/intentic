import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { nextTick } from "vue";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// Home's chat is kept out of the panel's tabs, and follows what is connected in the sandbox as every tab does.

const OFFERED = `gemini-3.5-flash`;
// What each of the daemon's connection reads answers here: nothing connected until a test says so.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: fakeSandboxRpc({
        providers: { models: async () => ({ models: [{ id: OFFERED, label: OFFERED }], default: OFFERED }) },
    }),
}));

const { loadProviderModels } = await import("../accounts/useChat-catalog");
await import("../accounts/useChat-accounts");
const { accountsLoaded, translatorAccounts } = await import("../../providers/providerAccounts");
const { endpointsLoaded } = await import("../../providers/providerCatalog");
const { Conversation } = await import("../session/conversation");
const { homeBesideTabs, openChats } = await import("./openChats");
const { conversations } = await import("./useChat-tabs");

const connectGoogle = (): void => {
    translatorAccounts.value = { ...translatorAccounts.value, gemini: [{ name: `google.json`, label: `ada@example.com` }] };
};

beforeEach(() => {
    resetSandboxScope();
    accountsLoaded.value = true;
    endpointsLoaded.value = true;
});

it(`moves an untouched Home chat onto the provider just connected, and onto a model that provider has`, async () => {
    const home = new Conversation(`home-of-ada`);
    homeBesideTabs.value = home;
    await nextTick();
    expect(home.selection.provider.value).toBe(`claude`);

    connectGoogle();
    await nextTick();
    expect(home.selection.provider.value).toBe(`gemini`);
    await loadProviderModels(`gemini`);
    expect(home.selection.model.value).toBe(OFFERED);
});

it(`moves a Home chat opened before anything was connected as it comes back on screen`, async () => {
    const home = new Conversation(`home-of-ada`);
    connectGoogle();
    await nextTick();
    expect(home.selection.provider.value).toBe(`claude`);
    homeBesideTabs.value = home;
    await nextTick();
    expect(home.selection.provider.value).toBe(`gemini`);
});

it(`leaves a Home chat that has started on the provider it runs on`, async () => {
    const home = new Conversation(`home-of-ada`);
    home.session.value = { id: `sess-1`, provider: `claude`, account: undefined, harness: `native` };
    homeBesideTabs.value = home;
    connectGoogle();
    await nextTick();
    expect(home.selection.provider.value).toBe(`claude`);
});

it(`counts a Home chat that is also a tab once`, () => {
    const [tab] = conversations.value;
    homeBesideTabs.value = tab;
    expect(openChats.value).toEqual(conversations.value);
});
