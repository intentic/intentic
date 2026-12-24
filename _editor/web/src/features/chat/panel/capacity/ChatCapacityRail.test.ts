// What the column says and does for its reader: which readings a press could not take, which chat's account is marked,
// and what a press on a row does to that chat. Which rows there are is chatCapacity.test.ts's.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { PLAN_GROUP } from "@intentic/sandbox-contract/models/allowances";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { defineComponent, h, nextTick, reactive } from "vue";
import { heldAccounts } from "../../../../models/conversations/accounts/useChat-accounts";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { registry } from "../../../../models/fleet/useAgents-registry";
import { accountsLoaded, providerAccounts, translatorAccounts } from "../../../../models/providers/providerAccounts";
import { formatReset } from "../../../../models/providers/usage/usageStatus";
import { mounting } from "../../../../testing/mounting";
import { runningTurn } from "../../../../testing/runningTurn";
import ChatCapacityRail from "./ChatCapacityRail.vue";
import { provideRailCarries, useRailCarries } from "./railCarries";

const mount = mounting();
const usage = (utilization: number, minutesAgo = 1): AccountUsage => ({
    measuredAt: Date.now() - minutesAgo * 60_000,
    groups: [{ id: PLAN_GROUP, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization, gates: `all` }] }],
});
const claudeAre = (accounts: Readonly<Record<string, Partial<OauthAccount>>>): void => {
    providerAccounts.value = { claude: Object.entries(accounts).map(([id, over]) => ({ id, label: `${id}@example.com`, connectedAt: 0, ...over })) };
};
const googleIs = (utilization: number): void => {
    translatorAccounts.value = { codex: [], grok: [], kimi: [], gemini: [{ name: `g`, label: `g@example.com`, usage: usage(utilization) }] };
};
// The chat beside the rail, on this Claude account.
const chatOn = (account: string): Conversation => {
    const conversation = new Conversation(`beside`);
    conversation.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5-5` }, account });
    return conversation;
};

beforeEach(() => void (accountsLoaded.value = true));
afterEach(() => {
    providerAccounts.value = {};
    translatorAccounts.value = { codex: [], grok: [], kimi: [], gemini: [] };
    heldAccounts.value = [];
    registry.value = [];
});

// The age beside the refresh control leaves out what no press can move; silence about it made the control read as broken.
describe(`readings the provider is holding off`, () => {
    // A park still standing: one that has passed is no longer a reason for anything.
    const UNTIL = Math.floor(Date.now() / 1000) + 1_800;
    const saying = (...held: [account: string, resumesAt: number][]): string => {
        heldAccounts.value = held.map(([account, resumesAt]) => ({ provider: `claude`, account, resumesAt }));
        return mount(ChatCapacityRail).textContent ?? ``;
    };

    it(`are named, or counted where this window has no row for one, with the soonest retry, until it passes`, () => {
        claudeAre({ a: { usage: usage(60, 600) } });
        expect(saying([`a`, UNTIL])).toContain(`Can't re-read a@example.com yet, retry ${formatReset(UNTIL)}`);
        expect(saying([`a`, UNTIL], [`gone`, UNTIL + 300])).toContain(`Can't re-read 2 accounts yet, retry ${formatReset(UNTIL)}`);
        expect(saying([`a`, UNTIL - 3_600])).not.toContain(`Can't re-read`);
    });

    it(`are not said of an account that lost its seat, which its organisation has to give back`, () => {
        claudeAre({ a: { seatRefusal: `Disabled by your organization`, usage: usage(72, 600) }, own: { usage: usage(24) } });
        const said = saying([`a`, UNTIL]);
        expect(said).toContain(`1 can't serve · no seat`);
        expect(said).toContain(`ask an org admin for a seat`);
        expect(said).not.toContain(`Can't re-read`);
    });
});

// The pane's own chip steps aside only while the rail draws that very account's figures.
it(`tells the panel which account's allowance it is saying for the chat beside it`, async () => {
    claudeAre({ a: { usage: usage(10) }, b: { usage: usage(40) } });
    const Pane = defineComponent(() => {
        const carried = useRailCarries();
        return () => h(`output`, carried.value ?? ``);
    });
    const rail = reactive({ drawn: true });
    const conversation = chatOn(`b`);
    const Panel = defineComponent(() => {
        provideRailCarries(() => true);
        return () => [rail.drawn ? h(ChatCapacityRail, { conversation }) : undefined, h(Pane)];
    });
    const chip = mount(Panel).querySelector(`output`)!;
    await nextTick();
    expect(chip.textContent).toBe(`claude:b`);
    rail.drawn = false;
    await nextTick();
    await nextTick();
    expect(chip.textContent).toBe(``);
});

// Under a Finished lane scrolling past its window the column gives the cards its height.
it(`folds to the roomiest account's figure while the height is needed, opens in place, and folds again at the next need`, async () => {
    claudeAre({ a: { usage: usage(38) }, b: { usage: usage(90) } });
    const props = reactive({ fold: true });
    const el = mount(ChatCapacityRail, props);
    const toggle = (): HTMLButtonElement | null => el.querySelector(`button[aria-expanded]`);
    const needed = async (fold: boolean): Promise<void> => {
        props.fold = fold;
        await nextTick();
    };
    expect(toggle()?.getAttribute(`aria-label`)).toBe(`Usage left: Claude Code 62% left`);
    expect(el.textContent).not.toContain(`a@example.com`);

    toggle()?.click();
    await nextTick();
    expect([toggle()?.getAttribute(`aria-expanded`), el.textContent?.includes(`a@example.com`)]).toEqual([`true`, true]);
    await needed(false);
    expect(toggle()).toBeNull();
    await needed(true);
    expect(toggle()?.getAttribute(`aria-expanded`)).toBe(`false`);
});

// Beside a chat the rows are a list to pick from: the picker's own accounts, over every provider at once.
describe(`a row pressed beside a chat`, () => {
    const beside = async (conversation: Conversation) => {
        claudeAre({ a: { usage: usage(10) }, b: { usage: usage(40) } });
        googleIs(20);
        const el = mount(ChatCapacityRail, { conversation });
        await nextTick();
        const picks = (): HTMLButtonElement[] => [...el.querySelectorAll<HTMLButtonElement>(`button[data-account-pick]`)];
        return {
            picks,
            rowOf: (name: string): HTMLButtonElement => picks().find((row) => row.getAttribute(`aria-label`)?.includes(name))!,
            current: () => [...el.querySelectorAll(`[aria-current="true"]`)].map((row) => row.getAttribute(`aria-label`)?.split(` · `)[0]),
            marked: () => el.querySelectorAll(`[data-mine]`).length,
        };
    };

    it(`moves the mark and the chat's next turn to it, whichever provider it is, leaving the caret where it was`, async () => {
        const conversation = chatOn(`a`);
        const { rowOf, current } = await beside(conversation);
        const down = new MouseEvent(`mousedown`, { bubbles: true, cancelable: true });
        rowOf(`b@example.com`).dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        rowOf(`b@example.com`).click();
        await nextTick();
        expect(conversation.selection.account.value).toBe(`b`);
        expect(rowOf(`b@example.com`).getAttribute(`aria-current`)).toBe(`true`);

        rowOf(`Google`).click();
        await waitFor(() => expect(conversation.selection.provider.value).toBe(`gemini`));
        await nextTick();
        expect(current()).toEqual([`Google`]);
    });

    it(`waits, saying so, while the chat's turn is running`, async () => {
        const conversation = chatOn(`a`);
        const { rowOf } = await beside(conversation);
        runningTurn(conversation.turn);
        await nextTick();
        const row = rowOf(`b@example.com`);
        expect(row.getAttribute(`aria-disabled`)).toBe(`true`);
        expect(row.getAttribute(`aria-label`)).toContain(`Pick another account once this turn ends`);
        row.click();
        await nextTick();
        expect(conversation.selection.account.value).toBe(`a`);
    });

    it(`is a reading alone where the chat is not the reader's to pick for`, async () => {
        const card: AgentSummary = {
            id: `beside`,
            status: `ready`,
            provider: `claude`,
            harness: `native`,
            updatedAt: 0,
            attention: {
                plan: false,
                question: false,
                permission: false,
                capability: false,
                credential: false,
                conflict: false,
            },
        };
        const conversation = chatOn(`a`);
        // Another member's private chat, shown to the reader for a day: they may read it, and nothing they press writes into it.
        registry.value = [{ ...card, seal: { via: `grant`, until: Date.now() + 60_000 } }];
        const { picks, marked } = await beside(conversation);
        expect([picks().length, marked()]).toEqual([0, 1]);
        registry.value = [card];
        await nextTick();
        expect([picks().length, marked()]).toEqual([3, 1]);
        // Another sandbox's chat spends none of these accounts.
        conversation.box.value = `sb-elsewhere`;
        await nextTick();
        expect([picks().length, marked()]).toEqual([0, 0]);
    });
});
