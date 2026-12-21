// needs jsdom: pins position (data itself is pinned in usageStatus.test.ts), specifically that an account
// heading sits visually above the pool meters it groups, not styled like one of them.
import "@intentic/testing/dom";
import type { AccountUsage, TranslatorAccounts } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, GOOGLE_GEMINI_GROUP, GOOGLE_THIRD_PARTY_GROUP, PLAN_GROUP } from "@intentic/sandbox-contract/models/allowances";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { type App, createApp, h, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as vueRouterOriginal from "vue-router";
import { RouterLinkStub } from "../../../testing/routerLinkStub";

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

let app: App | undefined;

const mount = (accounts: OauthAccount[], routed: TranslatorAccounts = NO_ROUTED): HTMLElement => {
    providerAccounts.value = { claude: accounts };
    translatorAccounts.value = routed;
    accountsLoaded.value = true;
    const el = document.createElement(`div`);
    document.body.append(el);
    // Icon and v-tooltip are registered app-wide by installUi; stand-ins keep this off the whole UI plugin.
    app = createApp({ render: () => h(PlanLimitsPanel) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};

afterEach(() => {
    // Shared usage map outlives the rows that seeded it; reset so a reused id doesn't inherit a stale reading.
    usageByAccount.value = {};
    providerCapacities.value = {};
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

// Found by name, not position or index, since the tiers themselves are what this file tests.
const accountLine = (el: HTMLElement, label: string): HTMLElement | undefined =>
    [...el.querySelectorAll(`span`)].find((span) => span.textContent?.trim() === label);

it(`sets an account a tier above the pools it heads, so an email cannot read as a fourth meter`, () => {
    const el = mount([claudeAccount({}), claudeAccount({ id: `acc-2`, label: `second@example.com` })]);

    const account = accountLine(el, `first@example.com`);
    const pool = accountLine(el, `5-hour session`);
    // Three-tier scale (chat.css): meta 2xs, body xs, title sm. Pools sit at meta; the heading account is a step up.
    expect(account?.className).toContain(`text-xs`);
    expect(account?.className).toContain(`text-content`);
    expect(pool?.className).toContain(`text-2xs`);
    expect(pool?.className).toContain(`text-muted`);
});

it(`names who an account signs in as when its own label does not`, () => {
    const el = mount([claudeAccount({ label: `Claude`, email: `someone@corp.example` })]);
    // A lone account's identity appears on the provider line itself, where the reader already is.
    expect(el.textContent).toContain(`Claude · someone@corp.example`);
});

it(`does not print an identity twice for an account already named by its email`, () => {
    const el = mount([claudeAccount({ label: `first@example.com`, email: `first@example.com` })]);
    expect(el.textContent?.match(/first@example\.com/g)?.length).toBe(1);
});

// the alarm, pins what this screen may shout about: a credential no turn can run on, never a merely spent pool (the
// ordinary state of a fleet, already counted in capacity).

const spent: AccountUsage = {
    measuredAt: Date.now(),
    groups: [{ id: PLAN_GROUP, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, utilization: 96, gates: `all` }] }],
};

const alarm = (el: HTMLElement): HTMLElement | undefined =>
    [...el.querySelectorAll(`span`)].find((span) => span.textContent?.trim() === `Needs action`);

// One fix's line, read as the reader does: its title, then how many.
const fixLine = (el: HTMLElement, title: string): string =>
    [
        ...([...el.querySelectorAll(`span`)].find((span) => span.textContent?.trim() === title)?.parentElement?.children ?? []),
    ]
        .map((child) => child.textContent?.trim())
        .join(` `);

it(`stays silent about a fleet that is merely spent: the pools reopen on their own`, () => {
    const el = mount([1, 2, 3, 4, 5].map((n) => claudeAccount({ id: `acc-${n}`, label: `account-${n}@example.com`, usage: spent })));

    expect(alarm(el)).toBeUndefined();
    // Still counted, just not alarmed: the capacity strip already shows this.
    expect(el.textContent).toContain(`0 of 5 accounts have room`);
});

it(`states the fix once and spends the rest of the section on names`, () => {
    const el = mount([
        claudeAccount({ id: `acc-1`, label: `first@example.com`, usage: undefined, needsReauth: true }),
        claudeAccount({ id: `acc-2`, label: `second@example.com`, usage: undefined, needsReauth: true }),
        claudeAccount({ id: `acc-3`, label: `third@example.com`, usage: spent }),
    ]);

    expect(alarm(el)?.textContent?.trim()).toBe(`Needs action`);
    // The condition, its count and its fix, once, above the accounts it holds.
    expect(fixLine(el, `Signed out`)).toBe(`Signed out 2 Reconnect`);
    expect(el.textContent?.match(/Reconnect/g)?.length).toBe(1);
    const section = alarm(el)?.parentElement;
    expect(section?.textContent).toContain(`first@example.com`);
    // The spent (not expired) account is excluded from the named list.
    expect(section?.textContent).not.toContain(`third@example.com`);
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

it(`caps the names rather than growing a column again, and says how many it held back`, async () => {
    // Zero-padded so label sort matches numeric order, keeping "the last three" as expected.
    const el = mount(
        Array.from({ length: 15 }, (_, index) => {
            const name = `account-${String(index).padStart(2, `0`)}@example.com`;
            return claudeAccount({ id: `acc-${index}`, label: name, usage: undefined, needsReauth: true });
        }),
    );

    expect(fixLine(el, `Signed out`)).toBe(`Signed out 15 Reconnect`);
    const more = [...el.querySelectorAll(`button`)].find((button) => /\+3 more/.test(button.textContent ?? ``));
    expect(el.textContent).not.toContain(`account-14@example.com`);

    more?.click();
    await nextTick();
    expect(el.textContent).toContain(`account-14@example.com`);
});

it(`groups Google's families under their own headings and draws unknown-length windows without a weekly label`, () => {
    const THIRD_PARTY = { id: GOOGLE_THIRD_PARTY_GROUP, label: `Claude and GPT models`, gates: { models: [`claude`, `gpt`] } };
    const GEMINI = { id: GOOGLE_GEMINI_GROUP, label: `Gemini models`, gates: { models: [`gemini`] } };
    const el = mount([], {
        ...NO_ROUTED,
        gemini: [
            {
                name: `g-1`,
                label: `ada@gmail.com`,
                usage: {
                    measuredAt: Date.now(),
                    groups: allowanceGroups([
                        { group: THIRD_PARTY, periodSeconds: 7 * 86_400, utilization: 29 },
                        { group: THIRD_PARTY, periodSeconds: 5 * 3_600, utilization: 36 },
                        { group: GEMINI, utilization: 18 },
                    ]),
                },
            },
        ],
    });

    expect(el.textContent).toContain(`Claude and GPT models`);
    expect(el.textContent).toContain(`Weekly`);
    expect(el.textContent).toContain(`5-hour session`);
    expect(el.textContent).toContain(`Gemini models`);
    expect(el.textContent).toContain(`82% left`);
    expect(el.textContent).not.toContain(`Weekly · Gemini models`);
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
