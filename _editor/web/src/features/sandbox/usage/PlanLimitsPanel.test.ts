// needs jsdom: pins position (data itself is pinned in usageStatus.test.ts), specifically that an account
// heading sits visually above the pool meters it groups, not styled like one of them.
import "@intentic/testing/dom";
import type { AccountUsage, TranslatorAccounts } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { PLAN_GROUP } from "@intentic/sandbox-contract/models/allowances";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { nextTick } from "vue";
import * as vueRouterOriginal from "vue-router";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import { mounting } from "../../../testing/mounting";

const render = mounting();

// SAFETY: the panel's one link passes a string `to`, which the stub renders as the anchor RouterLink would; vue-router's
// own type describes the whole component API, which no stub can claim to be.
jest.doMock(`vue-router`, () => ({ ...vueRouterOriginal, RouterLink: RouterLinkStub as never }));

// Import chain touches window.matchMedia (@intentic/ui useDevice) and window.env (environment.ts) at import time.

const { default: PlanLimitsPanel } = await import("./PlanLimitsPanel.vue");
const { accountsLoaded, providerAccounts, providerCapacities, translatorAccounts, usageByAccount } = await import("../../../models/providers/providerAccounts");
const { applySystemEvent } = await import("../live/systemEvents");

const NO_ROUTED: TranslatorAccounts = { codex: [], grok: [], kimi: [], gemini: [] };

// Mirrors real accounts: some named by email, one still carrying the provider's default name.
const claudeAccount = (over: Partial<OauthAccount>): OauthAccount => ({
    id: `acc-1`,
    label: `first@example.com`,
    connectedAt: 0,
    usage: { measuredAt: Date.now(), groups: [{ id: PLAN_GROUP, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, utilization: 44, gates: `all` }] }] },
    ...over,
});

const mount = (accounts: OauthAccount[], routed: TranslatorAccounts = NO_ROUTED): HTMLElement => {
    providerAccounts.value = { claude: accounts };
    translatorAccounts.value = routed;
    accountsLoaded.value = true;
    // Icon and v-tooltip are registered app-wide by installUi; stand-ins keep this off the whole UI plugin.
    return render(PlanLimitsPanel);
};

afterEach(() => {
    // Shared usage map outlives the rows that seeded it; reset so a reused id doesn't inherit a stale reading.
    usageByAccount.value = {};
    providerCapacities.value = {};
});

// the alarm, pins what this screen may shout about: a credential no turn can run on, never a merely spent pool (the
// ordinary state of a fleet, already counted in capacity).

const spent: AccountUsage = {
    measuredAt: Date.now(),
    groups: [{ id: PLAN_GROUP, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, utilization: 96, gates: `all` }] }],
};

const alarm = (el: HTMLElement): HTMLElement | undefined =>
    [...el.querySelectorAll(`span`)].find((span) => span.textContent?.trim() === `Needs action`);

it(`stays silent about a fleet that is merely spent: the pools reopen on their own`, () => {
    const el = mount([1, 2, 3, 4, 5].map((n) => claudeAccount({ id: `acc-${n}`, label: `account-${n}@example.com`, usage: spent })));

    expect(alarm(el)).toBeUndefined();
    // Still counted, just not alarmed: the capacity strip already shows this.
    expect(el.textContent).toContain(`0 of 5 accounts have room`);
});

// A Google credential with no Antigravity project reads as neither spent nor unread: its weekly allowance is
// untouched and no turn can spend it. Counting it as capacity is what let a fleet read 100% with room in it.
it(`names a routed credential benched for good, and keeps it out of the capacity count`, () => {
    const el = mount([claudeAccount({ id: `acc-1`, label: `first@example.com`, usage: spent })], {
        ...NO_ROUTED,
        gemini: [
            { name: `g-1`, label: `new@gmail.com`, cooling: { reason: `no Antigravity project on this Google account` } },
            { name: `g-2`, label: `busy@gmail.com`, usage: spent, cooling: { until: 1_700_003_600, reason: `Individual quota reached` } },
        ],
    });

    expect(alarm(el)?.textContent?.trim()).toBe(`Needs action`);
    // The provider's own sentence is a hover, not a paragraph: the line itself stays a few words long.
    expect(alarm(el)?.parentElement?.textContent).not.toContain(`no Antigravity project on this Google account`);
    // Two accounts are a question about room; the third is not one of them, and says so in the legend instead.
    expect(el.textContent).toContain(`0 of 2 accounts have room`);
    expect(el.textContent).toContain(`can't serve`);
});

// Older daemons still send flat `windows` over `/events`; converting on arrival lets the panel draw them without falling back.
it(`draws legacy flat-windows frames pushed over the event stream`, async () => {
    const el = mount([{ id: `acc-legacy`, label: `legacy@example.com`, connectedAt: 0 }]);
    expect(el.textContent).toContain(`No reading yet.`);

    // An older daemon's flat-windows frame, as the stream hands it over: JSON, undecoded.
    const legacyEvent: Parameters<typeof applySystemEvent>[0] = JSON.parse(
        JSON.stringify({
            kind: `accountUsage`,
            provider: `claude`,
            account: `acc-legacy`,
            usage: {
                measuredAt: Date.now(),
                windows: [
                    { kind: `seven_day`, utilization: 25, gates: `all` },
                    { kind: `five_hour`, utilization: 10, gates: `all` },
                ],
            },
        }),
    );
    applySystemEvent(legacyEvent, `sbx-1`);
    await nextTick();

    expect(el.textContent).toContain(`Weekly · all models`);
    expect(el.textContent).toContain(`75% left`);
    expect(el.textContent).toContain(`5-hour session`);
    expect(el.textContent).toContain(`90% left`);
});
