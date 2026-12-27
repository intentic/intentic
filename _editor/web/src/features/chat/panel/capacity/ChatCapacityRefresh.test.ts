// When the column reads the limits again: by itself where that costs nothing, and at once on a second press on the row
// the chat is already on, which is the only control it has for it.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { PlanLimitsRefreshed } from "@intentic/sandbox-contract/contracts/usage.contract";
import { PLAN_GROUP } from "@intentic/sandbox-contract/models/allowances";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { nextTick, reactive } from "vue";
import { mounting } from "../../../../testing/mounting";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

const HELD_UNTIL = Math.floor(Date.now() / 1000) + 1_800;
const account = (id: string, utilization: number): OauthAccount => ({
    id,
    label: `${id}@example.com`,
    connectedAt: 0,
    usage: {
        measuredAt: Date.now() - 4 * 60_000,
        groups: [{ id: PLAN_GROUP, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization, gates: `all` }] }],
    },
});
const accounts = [account(`a`, 10), account(`b`, 40)];
const refreshPlanLimits = jest.fn<(input: { force?: boolean }) => Promise<PlanLimitsRefreshed>>();
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({
        usage: { refreshPlanLimits },
        accounts: { accounts: async ({ provider }: { provider: string }) => ({ accounts: provider === `claude` ? accounts : [] }) },
        translator: { accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [] }) },
        agent: { refusals: async () => ({ refusals: {}, switchOffs: {} }) },
        providers: { list: async () => ({ native: [], agents: [], endpoints: [], loops: {} }), models: async () => ({ models: [], default: `` }) },
    }),
}));

const { heldAccounts } = await import("../../../../models/conversations/accounts/useChat-accounts");
const { Conversation } = await import("../../../../models/conversations/session/conversation");
const { accountsLoaded, providerAccounts } = await import("../../../../models/providers/providerAccounts");
const { formatReset } = await import("../../../../models/providers/usage/usageStatus");
const { receiveDesktopShown } = await import("../../../../workbench/window/onScreen");
const { default: ChatCapacityRail } = await import("./ChatCapacityRail.vue");

const mount = mounting();
const ANSWER: PlanLimitsRefreshed = { ok: true, held: [] };
const asked = (): (boolean | undefined)[] => refreshPlanLimits.mock.calls.map(([input]) => input.force);

// The column beside a chat on Claude's account `a`, once what it asks on arrival has been answered.
const beside = async (props: { fold?: boolean } = {}) => {
    const conversation = new Conversation(`beside`);
    conversation.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5-5` }, account: `a` });
    const el = mount(ChatCapacityRail, { conversation, ...props });
    await waitFor(() => expect(asked()).toEqual([false]));
    await nextTick();
    refreshPlanLimits.mockClear();
    const rowOf = (name: string): HTMLButtonElement =>
        [...el.querySelectorAll<HTMLButtonElement>(`button[data-account-pick]`)].find((row) => row.getAttribute(`aria-label`)?.includes(name))!;
    return {
        el,
        conversation,
        rowOf,
        // What the row says over its bars, while it says it.
        over: (name: string): string | undefined => {
            const says = rowOf(name).querySelector(`[data-row-refresh].opacity-100`);
            return says?.textContent?.replaceAll(`\u00a0`, ` `).trim();
        },
        point: async (name: string, on: boolean): Promise<void> => {
            rowOf(name).dispatchEvent(new Event(on ? `pointerenter` : `pointerleave`));
            await nextTick();
        },
    };
};

beforeEach(() => {
    accountsLoaded.value = true;
    providerAccounts.value = { claude: accounts };
    refreshPlanLimits.mockReset().mockResolvedValue(ANSWER);
});
afterEach(() => {
    providerAccounts.value = {};
    heldAccounts.value = [];
});

describe(`the row the chat is on`, () => {
    it(`offers a refresh under the pointer, reads every limit on a press, and shows what it read until pointed at again`, async () => {
        const { conversation, rowOf, over, point } = await beside();
        expect([over(`a@`), rowOf(`a@`).getAttribute(`aria-label`)?.endsWith(` · Refresh`)]).toEqual([undefined, true]);
        await point(`a@`, true);
        expect(over(`a@`)).toBe(`Refresh · 4m ago`);

        const read = Promise.withResolvers<PlanLimitsRefreshed>();
        refreshPlanLimits.mockReturnValue(read.promise);
        rowOf(`a@`).click();
        await waitFor(() => expect(rowOf(`a@`).getAttribute(`aria-busy`)).toBe(`true`));
        expect([asked(), conversation.selection.account.value]).toEqual([[true], `a`]);
        // Said while it reads, wherever the pointer has gone.
        await point(`a@`, false);
        expect(over(`a@`)).toBe(`Refresh · 4m ago`);
        await point(`a@`, true);

        read.resolve(ANSWER);
        await waitFor(() => expect(over(`a@`)).toBeUndefined());
        expect(rowOf(`a@`).getAttribute(`aria-busy`)).toBeNull();
        await point(`a@`, false);
        await point(`a@`, true);
        expect(over(`a@`)).toBe(`Refresh · 4m ago`);
    });

    it(`says when it can be read again while its provider is holding reads off`, async () => {
        refreshPlanLimits.mockResolvedValue({ ok: true, held: [{ provider: `claude`, account: `a`, resumesAt: HELD_UNTIL }] });
        const { over, point } = await beside();
        await waitFor(() => expect(heldAccounts.value).toHaveLength(1));
        await point(`a@`, true);
        expect(over(`a@`)).toBe(`No refresh until ${formatReset(HELD_UNTIL)}`);
    });
});

it(`asks for what has gone old as another account is picked, without saying refresh over the row just pressed`, async () => {
    const { conversation, rowOf, over, point } = await beside();
    await point(`b@`, true);
    expect(over(`b@`)).toBeUndefined();
    rowOf(`b@`).click();
    await waitFor(() => expect(rowOf(`b@`).getAttribute(`aria-current`)).toBe(`true`));
    expect([conversation.selection.account.value, asked(), over(`b@`)]).toEqual([`b`, [false], undefined]);
    await point(`b@`, false);
    await point(`b@`, true);
    expect(over(`b@`)).toBe(`Refresh · 4m ago`);
});

it(`asks again as the window is come back to, and as it is opened from its one row`, async () => {
    const props = reactive({ fold: true });
    const { el } = await beside(props);
    el.querySelector<HTMLButtonElement>(`button[aria-expanded="false"]`)!.click();
    await waitFor(() => expect(asked()).toEqual([false]));
    receiveDesktopShown(false);
    await nextTick();
    expect(asked()).toEqual([false]);
    receiveDesktopShown(true);
    await waitFor(() => expect(asked()).toEqual([false, false]));
});
