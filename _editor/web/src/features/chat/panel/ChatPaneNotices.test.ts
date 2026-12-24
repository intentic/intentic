// The notices over the composer that are not the account gate's: a hosted machine's last hours, and a sign-in the next turn
// would meet expired.
import "@intentic/testing/dom";
import type { HostedPlanState } from "@intentic/api-contract";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { defineComponent, nextTick, ref, shallowRef } from "vue";
import * as vueRouterOriginal from "vue-router";
import type { ServingAccount } from "../../../models/conversations/accounts/servingAccount";
import { hostedLane, hostedMachine, hostedPlanState, spentHours } from "../../../testing/hostedPlan";
import { mounting } from "../../../testing/mounting";
import { RouterLinkStub } from "../../../testing/routerLinkStub";

// The provider's accounts, and the one the next turn runs on as the selection resolves it (servingAccount).
const accounts = ref<OauthAccount[]>([]);
const servingAccount = ref<ServingAccount>();
jest.doMock(`../../../models/conversations/accounts/useChat-catalog`, () => ({ loadProviderModels: async () => {} }));
jest.doMock(`../../../models/conversations/panel/useChat-view`, () => ({
    usePaneView: () => ({
        conversation: shallowRef({
            conversationId: `agent-1`,
            box: ref(undefined),
            turn: {},
            selection: { servingAccount },
        }),
        provider: ref(`claude`),
        account: ref(undefined),
        accounts,
        streaming: ref(false),
        harness: ref(`claude-code`),
        model: ref(`claude-opus-5-5`),
    }),
}));
const active = ref<{ id: string; hosted: { region: string; warm: boolean } | null; tier: string }>();
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ reachable: ref(true), active, activeSandboxId: ref(undefined) }) }));
// Settable, so what counts as low is hostedHours.ts's own rule.
const hostedPlan = ref<HostedPlanState>();
jest.doMock(`../../../models/hosted-plan/useHostedPlan`, () => ({ useHostedPlan: () => ({ state: hostedPlan, offered: ref(true) }) }));
jest.doMock(`../../../models/fleet/useAgents`, () => ({ useAgents: () => ({ agentById: () => undefined, archived: ref([]), busyIds: ref([]) }) }));
// Each has its own suite, and reaches for a store these notices do not.
const silent = () => ({ default: defineComponent(() => () => undefined) });
for (const path of [
    `../accounts/ChatAccountPanel.vue`,
    `./seal/SealAsks.vue`,
    `./privacy/ChatPrivacyStrip.vue`,
    `./landing/ChatLandStrip.vue`,
    `./landing/ChatShipStrip.vue`,
]) {
    jest.doMock(path, silent);
}
jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, RouterLink: RouterLinkStub as never }));

const { default: ChatPaneNotices } = await import("./ChatPaneNotices.vue");
const mount = mounting();

// Only on a hosted sandbox, only to its owner (a guest can't buy more), only while its machine's hours are low.
it(`warns a hosted sandbox's owner about its machine's last hours, and nobody else`, async () => {
    // An account whose one free machine has spent these minutes of the forty free hours.
    const spending = (minutes: number): HostedPlanState =>
        hostedPlanState(hostedLane([hostedMachine(`s1`, spentHours(minutes))], spentHours(minutes)));
    const hosted = { region: `arn`, warm: true };
    const root = mount(ChatPaneNotices);
    const said = async (sandbox: typeof active.value, minutes: number): Promise<boolean> => {
        active.value = sandbox;
        hostedPlan.value = spending(minutes);
        await nextTick();
        return root.textContent?.includes(`Free hours · 4h of 40h left this month`) ?? false;
    };
    expect(await said({ id: `s1`, hosted, tier: `owner` }, 2_160)).toBe(true);
    expect(await said({ id: `s1`, hosted, tier: `maintainer` }, 2_160)).toBe(false);
    expect(await said({ id: `local`, hosted: null, tier: `owner` }, 2_160)).toBe(false);
    expect(await said({ id: `s1`, hosted, tier: `owner` }, 600)).toBe(false);
    active.value = undefined;
});

// On auto the account is the daemon's own pick, which skips an expired first one: a chat that will run fine is not told to
// reconnect.
it(`asks for a reconnect only when the account the next turn runs on has lost its sign-in`, async () => {
    accounts.value = [
        { id: `expired`, label: `Work`, connectedAt: 0, needsReauth: true, detail: `Work's sign-in expired.` },
        { id: `fine`, label: `Personal`, connectedAt: 0 },
    ];
    servingAccount.value = { id: `fine`, byAllowance: true };
    const root = mount(ChatPaneNotices);
    expect(root.textContent).not.toContain(`Work's sign-in expired.`);
    servingAccount.value = { id: `expired`, byAllowance: false };
    await nextTick();
    expect(root.textContent).toContain(`Work's sign-in expired.`);
});
