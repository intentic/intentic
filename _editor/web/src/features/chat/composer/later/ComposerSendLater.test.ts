// The resets offered are the ones of the allowance the chat's next turn spends, whoever holds its sign-in.
import "@intentic/testing/dom";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { h } from "vue";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { providerAccounts, translatorAccounts, usageByAccount } from "../../../../models/providers/providerAccounts";
import { mounting } from "../../../../testing/mounting";
import ComposerSendLater from "./ComposerSendLater.vue";

const MINUTE = 60_000;
const NOW = new Date(2026, 9, 2, 20, 19).getTime();

const mount = mounting();
beforeEach(() => jest.useFakeTimers({ now: NOW }));
afterEach(() => {
    jest.useRealTimers();
    providerAccounts.value = { ...providerAccounts.value, claude: [] };
    translatorAccounts.value = { ...translatorAccounts.value, kimi: [] };
    usageByAccount.value = {};
});

const usage = (): AccountUsage => ({
    measuredAt: NOW,
    groups: allowanceGroups([
        { group: { id: PLAN_GROUP, gates: `all` }, periodSeconds: 5 * 3_600, utilization: 67, resetsAt: Math.round((NOW + 120 * MINUTE) / 1_000) },
    ]),
});

// Until 2026-12-28 a chat on a subscription the sandbox spreads turns over (Kimi, Gemini) was offered no reset at all.
it.each([
    [`claude`, `claude-opus-5-5`, () => (providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `work`, label: `Work`, connectedAt: 1, usage: usage() }] })],
    [`kimi`, `kimi-k3`, () => (translatorAccounts.value = { ...translatorAccounts.value, kimi: [{ name: `kimi.json`, label: `Kimi`, usage: usage() }] })],
])(`offers a %s chat both sides of its five hours' reset`, (provider, value, signIn) => {
    signIn();
    const conversation = new Conversation(`c1`);
    conversation.selection.apply({ kind: `selectModel`, pick: { provider, value } });
    const host = mount({ render: () => h(ComposerSendLater, { conversation }) });

    expect([...host.querySelectorAll(`[data-later-reset]`)].map((press) => press.getAttribute(`aria-label`))).toEqual([
        `5-hour session, 1h before, 21:20 today · 1h 1m`,
        `5-hour session, After, 22:20 today · 2h 1m`,
    ]);
});
