// The notices over the composer that are not the account gate's: a hosted machine's last hours, and a sign-in the next turn
// would meet expired.
import "@intentic/testing/dom";
import type { HostedPlanState } from "@intentic/api-contract";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { type App, createApp, defineComponent, h, nextTick, ref, shallowRef } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as vueRouterOriginal from "vue-router";
import { hostedLane, hostedMachine, hostedPlanState, spentHours } from "../../../testing/hostedPlan";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import type { ServingAccount } from "../../../models/conversations/accounts/servingAccount";

const provider = ref<AgentProvider>(`claude`);
const reachable = ref(true);
const streaming = ref(false);
const resume = jest.fn(async () => {});
// The provider's accounts, and the one the next turn runs on as the selection resolves it (servingAccount).
const accounts = ref<OauthAccount[]>([]);
const servingAccount = ref<ServingAccount | undefined>(undefined);

// The pane's own view, injected as the real strip would from ChatPane, mounted here directly.
jest.doMock(`../../../models/conversations/accounts/useChat-catalog`, () => ({ loadProviderModels: jest.fn(async () => {}) }));
jest.doMock(`../../../models/conversations/panel/useChat-view`, () => ({
    usePaneView: () => ({
        // Shallow, as the conversation list holds them (sandboxShallowRef): a deep ref would unwrap the selection's refs.
        conversation: shallowRef({ conversationId: `agent-1`, box: ref(undefined), turn: { resume }, selection: { servingAccount } }),
        provider,
        account: ref(undefined),
        accounts,
        streaming,
        harness: ref(`claude-code`),
        model: ref(`gemini-flash-latest`),
        selectModel: () => {},
        selectHarness: () => {},
        selectAccount: () => {},
    }),
}));
// The active sandbox, for the hosted-hours strip: a hosted row its reader owns, or nothing.
const active = ref<{ id: string; hosted: { region: string; warm: boolean } | null; tier: string } | undefined>(undefined);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ reachable, active, activeSandboxId: ref<string | undefined>(undefined) }) }));
// The plan state as the strip reads it: settable, so what counts as low is hostedHours.ts's own rule.
const hostedPlan = ref<HostedPlanState | undefined>(undefined);
const planOffered = ref(true);
jest.doMock(`../../../models/hosted-plan/useHostedPlan`, () => ({ useHostedPlan: () => ({ state: hostedPlan, offered: planOffered }) }));
// An account whose one free machine, s1, has spent `usedMinutes` of the forty free hours.
const spending = (usedMinutes: number): HostedPlanState =>
    hostedPlanState(hostedLane([hostedMachine(`s1`, spentHours(usedMinutes))], spentHours(usedMinutes)));
// The conversation's own board row, for what its run has changed so far.
const agentRow = ref<{ id: string; status: string; diff?: { files: number; insertions: number; deletions: number } } | undefined>(undefined);
jest.doMock(`../../../models/fleet/useAgents`, () => ({
    useAgents: () => ({
        agentById: () => agentRow.value,
        archived: ref([]),
        loadArchived: jest.fn(async () => {}),
        restore: jest.fn(),
        busyIds: ref([]),
    }),
}));
// The account gate is its own component with its own test; this file is about the notices beneath it.
jest.doMock(`../accounts/ChatAccountPanel.vue`, () => ({ default: defineComponent({ name: `ChatAccountPanel`, setup: () => () => undefined }) }));
// The needs strip reads the sandbox's needs store, which is not what these notices are about.
// Who asks to read a private conversation is answered through the seal's writes, which pull in the fleet's action layer.
jest.doMock(`./seal/SealAsks.vue`, () => ({ default: defineComponent({ name: `SealAsks`, setup: () => () => undefined }) }));
// The privacy shield's strip reads the shield's own status, and has its own test (privacy/ChatPrivacyStrip.test.ts).
jest.doMock(`./privacy/ChatPrivacyStrip.vue`, () => ({ default: defineComponent({ name: `ChatPrivacyStrip`, setup: () => () => undefined }) }));
// The land and ship strips have their own tests (landing/); their presses would pull in the fleet's whole action layer
// and the git review here.
jest.doMock(`./landing/ChatLandStrip.vue`, () => ({ default: defineComponent({ name: `ChatLandStrip`, setup: () => () => undefined }) }));
jest.doMock(`./landing/ChatShipStrip.vue`, () => ({ default: defineComponent({ name: `ChatShipStrip`, setup: () => () => undefined }) }));
jest.doMock(`vue-router`, () => ({
    ...vueRouterOriginal,
    RouterLink: RouterLinkStub as never,
}));

const { default: ChatPaneNotices } = await import("./ChatPaneNotices.vue");
const { activeSandboxId } = await import("../../../app/storage/activeSandbox");
const { page, toInside } = await import("../../../lib/routes/links");

let app: App | undefined;
const mount = (): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(ChatPaneNotices) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

const named = (element: HTMLElement, label: string): HTMLElement | undefined =>
    [...element.querySelectorAll(`button, a`)].find((control): control is HTMLElement => control.textContent?.includes(label) === true);

beforeEach(() => {
    provider.value = `claude`;
    reachable.value = true;
    streaming.value = false;
    active.value = undefined;
    hostedPlan.value = undefined;
    accounts.value = [];
    servingAccount.value = undefined;
    agentRow.value = undefined;
    resume.mockClear();
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

// The last of the hours THIS sandbox spends, above the composer, to the one person spending them: only on a hosted
// sandbox, only its owner (a guest can't buy more), only while its machine's hours are low, with a door to Billing.
it(`warns a hosted sandbox's owner about its machine's last hours, and nobody else`, async () => {
    provider.value = `claude`;
    hostedPlan.value = spending(2_160);
    active.value = { id: `s1`, hosted: { region: `arn`, warm: true }, tier: `owner` };
    const root = mount();
    await nextTick();
    expect(root.textContent).toContain(`Free hours · 4h of 40h left this month`);
    expect(root.textContent).toContain(`Billing`);

    // A guest on the same sandbox is told nothing: the hours are the owner's to buy back.
    active.value = { id: `s1`, hosted: { region: `arn`, warm: true }, tier: `maintainer` };
    await nextTick();
    expect(root.textContent).not.toContain(`left this month`);

    // Nor is anyone on a sandbox on their own computer, whatever the account's hosted hours say, or while most of the
    // month remains.
    active.value = { id: `local`, hosted: null, tier: `owner` };
    await nextTick();
    expect(root.textContent).not.toContain(`left this month`);
    active.value = { id: `s1`, hosted: { region: `arn`, warm: true }, tier: `owner` };
    hostedPlan.value = spending(600);
    await nextTick();
    expect(root.textContent).not.toContain(`left this month`);
});

// The reconnect strip is about the credential the next turn runs on (servingAccount). On auto that is the daemon's own
// pick, which skips an expired first account, so a chat that will run fine is not told to reconnect.
it(`asks for a reconnect only when the account the next turn runs on has lost its sign-in`, async () => {
    provider.value = `claude`;
    accounts.value = [
        { id: `expired`, label: `Work`, connectedAt: 0, needsReauth: true, detail: `Work's sign-in expired.` },
        { id: `fine`, label: `Personal`, connectedAt: 0 },
    ];
    servingAccount.value = { id: `fine`, byAllowance: true };
    const root = mount();
    await nextTick();
    expect(root.textContent).not.toContain(`Work's sign-in expired.`);

    servingAccount.value = { id: `expired`, byAllowance: false };
    await nextTick();
    expect(named(root, `Reconnect`)?.textContent).toContain(`Work's sign-in expired.`);
});
