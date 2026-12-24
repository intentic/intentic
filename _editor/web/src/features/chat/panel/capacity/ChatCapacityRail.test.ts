// jsdom: the subject is what reaches the screen; data is pinned in chatCapacity.test.ts. This covers two ways the
// column stops being readable at its width:
//
// 1. a pool of many sign-ins nobody chooses between, drawn one row per account, restating one fact across a
//    column too narrow for it
// 2. a provider that has fallen off the list, so "spent" and "never connected" render as the same nothing, with
//    no Usage tab in this window to check
import "@intentic/testing/dom";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { AccountUsage, TranslatorAccounts } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, GOOGLE_GEMINI_GROUP, GOOGLE_THIRD_PARTY_GROUP, PLAN_GROUP } from "@intentic/sandbox-contract/models/allowances";
import { type App, createApp, h, nextTick } from "vue";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { runningTurn } from "../../../../testing/runningTurn";

// Import chain pulls in app-wide singletons reading browser globals at import time (matchMedia, window.env).
const { default: ChatCapacityRail } = await import("./ChatCapacityRail.vue");
const { accountsLoaded, providerAccounts, providerRefusals, translatorAccounts } = await import("../../../../models/providers/providerAccounts");
const { heldAccounts } = await import("../../../../models/conversations/accounts/useChat-accounts");
const { Conversation } = await import("../../../../models/conversations/session/conversation");
const { registry } = await import("../../../../models/fleet/useAgents-registry");
// The app's own reset formatter, not a copy: assertions check it carries the reset, not a fixed timezone string.
const { formatReset } = await import("../../../../models/providers/usage/usageStatus");

const NO_ROUTED: TranslatorAccounts = { codex: [], grok: [], kimi: [], gemini: [] };
const MEASURED_AT = Date.now() - 60_000;
const HOUR = 3_600;
const WEEK = 7 * 86_400;
// The clock in epoch seconds, as a reset is published: a pool past its reset reads lapsed (usageAt), so a reset a test
// means to be ahead is laid after it.
const NOW_SECONDS = Math.floor(Date.now() / 1000);
// A park still standing: one that has passed is no longer a reason for anything, so the rail drops it.
const HELD_UNTIL = Math.floor(Date.now() / 1000) + 1_800;

const weeklyUsage = (utilization: number, resetsAt?: number, measuredAt = MEASURED_AT): AccountUsage => {
    const win: AccountUsage[`groups`][number][`windows`][number] = { id: `plan:7d`, periodSeconds: WEEK, utilization, gates: `all` };
    if (resetsAt !== undefined) {
        win.resetsAt = resetsAt;
    }
    return {
        measuredAt,
        groups: [{ id: PLAN_GROUP, gates: `all`, windows: [win] }],
    };
};

const claude = (over: Partial<OauthAccount>): OauthAccount => ({ id: `acc`, label: `first@example.com`, connectedAt: 0, ...over });

// The chat beside the rail, on this Claude account.
const chatOn = (account: string): InstanceType<typeof Conversation> => {
    const conversation = new Conversation(`beside`);
    conversation.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5-5` }, account });
    return conversation;
};

// That chat's card on the board.
const CARD: AgentSummary = {
    id: `beside`,
    status: `ready`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 0,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
};

let app: App | undefined;

// `cursor`: the provider here that publishes no limits.
const mount = (accounts: Partial<OauthAccount>[], routed: TranslatorAccounts = NO_ROUTED, cursor: Partial<OauthAccount>[] = []): HTMLElement => {
    providerAccounts.value = { claude: accounts.map(claude), cursor: cursor.map(claude) };
    translatorAccounts.value = routed;
    accountsLoaded.value = true;
    const el = document.createElement(`div`);
    document.body.append(el);
    // Icon and v-tooltip are registered app-wide by installUi; stand-ins keep this test off the whole UI plugin.
    app = createApp({ render: () => h(ChatCapacityRail) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    unstubAllGlobals();
    document.body.innerHTML = ``;
    providerAccounts.value = {};
    translatorAccounts.value = NO_ROUTED;
    providerRefusals.value = {};
    heldAccounts.value = [];
    registry.value = [];
});

// The bars, by the width each was given, the one part of this column drawn rather than written.
const barWidths = (el: HTMLElement): string[] =>
    [...el.querySelectorAll<HTMLElement>(`.ui-meter-fill`)].map((bar) => bar.style.width).filter((width) => width !== ``);

// Reads only the drawn (aria-hidden) row, not the sr-only sentence beside it: `textContent` holds every fact
// twice by design, so counting across the whole subtree would count the medium, not a repetition.
const drawn = (el: HTMLElement): string => [...el.querySelectorAll(`[aria-hidden="true"]`)].map((node) => node.textContent ?? ``).join(` `);

// Everything a sighted reader sees: the page less what only the screen reader hears.
const visible = (el: HTMLElement): string => {
    // SAFETY: a deep clone of an element is an element of the same kind.
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(`.sr-only`).forEach((node) => node.remove());
    return copy.textContent ?? ``;
};
const remeasureButtons = (el: HTMLElement): HTMLButtonElement[] => [...el.querySelectorAll<HTMLButtonElement>(`button[aria-label*="easure plan limits"]`)];
const spoken = (el: HTMLElement): string[] => [...el.querySelectorAll(`.sr-only`)].map((node) => node.textContent ?? ``);

// The name each bar is drawn under: the window length it measures, fitting two bars per account.
const lanes = (el: HTMLElement): string[] =>
    [...el.querySelectorAll(`.text-3xs`)].map((node) => (node.textContent ?? ``).replaceAll(`\u00a0`, ` `).trim());

it(`draws one bar for a pool nobody picks among, and never a row per sign-in`, () => {
    const el = mount([], {
        ...NO_ROUTED,
        gemini: [4, 44, 100, 30, 12, 7].map((percent, index) => ({
            name: `gemini-${index}`,
            label: `radarsuspam${index}@gmail.com`,
            usage: weeklyUsage(percent),
        })),
    });

    // One bar for the pool as a whole: each account's use averaged, the spent one included (chatCapacity's
    // pooledPools), so (4+44+100+30+12+7)/6 used leaves about 67%. It drains, so its width is what the pool has left.
    expect(barWidths(el)).toEqual([`${100 - (4 + 44 + 100 + 30 + 12 + 7) / 6}%`]);
    // Not one address shown: the reader can't pick among these, so naming one would read as the account in use.
    expect(el.textContent).not.toContain(`radarsuspam`);
    // The pool's depth is the screen reader's count (drawn, a fraction beside every name was noise the bar answers): five
    // of six means one credential is exhausted (spentOutright).
    expect(spoken(el)[0]).toMatch(/^5 of 6 accounts have room/);
    expect(drawn(el)).not.toContain(`5/6`);
});

// A credential nothing can run on used to reach this column as neither an offer nor an absence: it sank below every
// measured row, was never drawn, and only showed up in the bottom half of the ratio. Connecting two such accounts to
// a spent fleet therefore changed one digit on screen and nothing else.
it(`names a credential that can serve nothing, and leaves it out of the ratio`, () => {
    const el = mount([], {
        ...NO_ROUTED,
        gemini: [
            {
                name: `g-1`,
                label: `one@gmail.com`,
                usage: weeklyUsage(41),
            },
            {
                name: `g-2`,
                label: `two@gmail.com`,
                usage: weeklyUsage(100),
            },
            // The daemon's own words for a Google account with no Antigravity project, benched with no instant to reopen.
            { name: `g-3`, label: `three@gmail.com`, cooling: { reason: `no Antigravity project on this Google account` } },
        ],
    });

    // Counted where the fix is, in the words of what is missing.
    expect(el.textContent).toContain(`1 can't serve`);
    expect(el.textContent).toContain(`no Antigravity project on this Google account`);
    expect(el.textContent).toContain(`reconnect on the Agent tab`);
    // One of the two accounts that could have room does; the third is not part of that question.
    expect(el.textContent).toContain(`1 of 2 accounts have room`);
});

// "Most room" names a comparison; a pool nobody has read has had none made, so it must not appear beside
// "no reading yet".
it(`does not claim a pool has the most room when nothing in it was measured`, () => {
    const el = mount([], {
        ...NO_ROUTED,
        grok: [
            { name: `grok-1`, label: `one@example.com` },
            { name: `grok-2`, label: `two@example.com` },
        ],
    });

    // Absent from both media: the drawn line and the spoken sentence are built separately.
    expect(el.textContent).not.toContain(`most room`);
    // The one true fact appears once on the drawn line, not once as the row's name and again below it.
    expect(drawn(el).match(/no reading yet/g)).toHaveLength(1);
    // The screen-reader sentence says only that, and how many accounts the line stands for: its one drawn figure.
    expect(spoken(el)).toEqual([`no reading yet`, `2 accounts with room`]);
    expect(drawn(el)).not.toContain(`more with room`);
});

it(`names a provider that has fallen off the list, and when it comes back`, () => {
    const el = mount([
        {
            id: `a`,
            label: `spent@example.com`,
            usage: weeklyUsage(100, NOW_SECONDS + 90_000),
        },
    ]);

    // No offer, so no bar: an empty track over a spent account is what this rail exists not to draw.
    expect(barWidths(el)).toEqual([]);
    expect(el.textContent).toContain(`Unavailable`);
    expect(el.textContent).toContain(`Claude Code`);
    // The absence is dated, not merely stated: waiting is the only thing left to do about it.
    expect(visible(el)).toContain(`spent · back ${formatReset(NOW_SECONDS + 90_000)}`);
});

// Every provider spent is the corner's whole column (the board's Finished lane, 2026-11-29): the controls ride its first
// line, so the age is never alone in a card; no sentence repeats what the lines say; and a credential that can't serve
// rides the column's mark, as it does beside bars, rather than taking a line of its own.
it(`keeps a spent fleet's column to one dated line per provider`, () => {
    const el = mount([
        {
            id: `a`,
            label: `spent@example.com`,
            usage: weeklyUsage(100, NOW_SECONDS + 90_000),
        },
        {
            id: `b`,
            label: `team@example.com`,
            seatRefusal: `Your organization has disabled Claude subscription access for Claude Code`,
        },
    ]);

    expect(visible(el)).not.toContain(`Usage left`);
    expect(remeasureButtons(el)).toHaveLength(1);
    expect(visible(el)).not.toContain(`Nothing has room right now`);
    expect(visible(el)).toContain(`Claude Code`);
    expect(visible(el)).not.toContain(`can't serve`);
    const mark = el.querySelector(`[data-capacity-mark]`);
    expect(mark?.textContent).toContain(`1 can't serve · no seat`);
    // The spent provider is drawn, so the mark's card does not list it a second time.
    expect(mark?.textContent).not.toContain(`Claude Code · spent`);
});

// Lines with no bar (a provider that publishes no limits, one spent outright) cost the column a row each under the bars;
// while bars stand there they ride one mark by the age instead, said in full to a screen reader.
it(`folds what has no bar into the column's mark while bars are drawn`, () => {
    const el = mount(
        [
            {
                id: `a`,
                label: `spent@example.com`,
                usage: weeklyUsage(100, NOW_SECONDS + 90_000),
            },
        ],
        {
            ...NO_ROUTED,
            gemini: [{ name: `g-1`, label: `g`, usage: weeklyUsage(40) }],
        },
        [{ id: `cursor-1`, label: `cursor` }],
    );

    expect(barWidths(el)).toEqual([`60%`]);
    const mark = el.querySelector(`[data-capacity-mark]`);
    expect(mark).not.toBeNull();
    expect(drawn(el)).not.toContain(`no published limits`);
    expect(drawn(el)).not.toContain(`Claude Code`);
    expect(mark?.textContent).toContain(`Cursor · no published limits`);
    expect(mark?.textContent).toMatch(/Unavailable.*Claude Code · spent/);
});

// The column has no heading row: its controls stand on the first provider's line and on no other, so the height goes to bars.
it(`puts the age and its mark on the first provider's row alone, under no heading`, () => {
    heldAccounts.value = [{ provider: `claude`, account: `a`, resumesAt: HELD_UNTIL }];
    const el = mount(
        [{ id: `a`, label: `first@example.com`, usage: weeklyUsage(60, undefined, Date.now() - 10 * 3_600_000) }],
        { ...NO_ROUTED, gemini: [{ name: `g-1`, label: `g`, usage: weeklyUsage(40) }] },
        [{ id: `cursor-1`, label: `cursor` }],
    );

    expect(visible(el)).not.toContain(`Usage left`);
    const [press, ...others] = remeasureButtons(el);
    expect(others).toEqual([]);
    const row = press?.closest(`[data-reveal]`);
    expect(row).toBe(el.querySelector(`[data-reveal]`));
    expect(row?.textContent).toMatch(/ago/);
    // One mark for what has no bar and for what a re-read could not reach: two of one glyph on a row read as two faults.
    const marks = el.querySelectorAll(`[data-capacity-mark]`);
    expect(marks).toHaveLength(1);
    expect(marks[0]?.querySelector(`.tabular-nums`)?.textContent).toBe(`1`);
    expect(marks[0]?.textContent).toContain(`Cursor · no published limits`);
    expect(marks[0]?.textContent).toContain(`Can't re-read first@example.com yet`);
});

// An account past the red line but not yet exhausted keeps its row; steering is by tone (danger red) rather than
// by dropping it, which read as the account having gone missing.
it(`draws an account that is nearly spent in the warning tone rather than dropping it: danger is the contract's spent line`, () => {
    const el = mount([
        {
            id: `a`,
            label: `first@example.com`,
            usage: weeklyUsage(96, NOW_SECONDS + 90_000),
        },
    ]);

    expect(barWidths(el)).toEqual([`4%`]);
    expect(el.textContent).not.toContain(`Unavailable`);
    expect(el.querySelector(`[aria-hidden="true"] .tabular-nums`)?.className).toContain(`text-warning`);
});

it.each([99.1, 99.5, 99.99, 99.9999])(`keeps a visible allowance below one percent at %s%% usage`, (utilization) => {
    const el = mount([
        {
            id: `edge`,
            usage: {
                measuredAt: MEASURED_AT,
                groups: allowanceGroups([
                    { group: { id: PLAN_GROUP, gates: `all` }, periodSeconds: WEEK, utilization },
                    { group: { id: PLAN_GROUP, gates: `all` }, periodSeconds: 5 * HOUR, utilization: 20 },
                ]),
            },
        },
    ]);

    expect(barWidths(el)).toEqual([`2%`, `80%`]);
    expect([...el.querySelectorAll(`[aria-hidden="true"] .tabular-nums`)].map((node) => node.textContent?.trim())).toEqual([`<1%`, `80%`]);
    expect(spoken(el)).toEqual([`Weekly · all models <1% left · 5-hour session 80% left, within Weekly · all models`]);
    expect(el.querySelector(`[aria-hidden="true"] .tabular-nums`)?.className).toContain(`text-warning`);
    expect(el.textContent).not.toContain(`Unavailable`);
});

it(`spells out for a screen reader what the bar says by its width`, () => {
    const el = mount([
        {
            id: `a`,
            label: `first@example.com`,
            usage: weeklyUsage(41, NOW_SECONDS + 90_000),
        },
    ]);

    // Every part the column shortens or drops is spoken here or nowhere; a bar is decoration to a screen reader.
    expect(spoken(el)).toContain(`Weekly · all models 59% left (resets ${formatReset(NOW_SECONDS + 90_000)})`);
    // Spoken once: the drawn row is hidden from the tree, or a reader would hear both the truncated and full line.
    expect(el.querySelector(`[aria-hidden="true"] .tabular-nums`)?.textContent?.trim()).toBe(`59%`);
});

// Both of an account's allowances are drawn, each beside its own window's length: one bar at the tighter of the
// two hid whether 87% meant an hour's wait or a week's rationing.
it(`draws both the session and the week, each named by its own window`, () => {
    const el = mount([
        {
            id: `a`,
            label: `first@example.com`,
            // No published resets: each window is current for its own length past the reading, and a reset still ahead
            // would draw its countdown beside the lane's name, which another test covers.
            usage: {
                measuredAt: MEASURED_AT,
                groups: allowanceGroups([
                    { group: { id: PLAN_GROUP, gates: `all` }, periodSeconds: 5 * HOUR, utilization: 12 },
                    { group: { id: PLAN_GROUP, gates: `all` }, periodSeconds: WEEK, utilization: 87 },
                ]),
            },
        },
    ]);

    // A bar each, at what its own pool has left, rather than one bar at the worse of the two.
    expect(barWidths(el)).toEqual([`13%`, `88%`]);
    // Each stands beside its window's length, short enough to need no legend; the week comes first.
    expect(lanes(el)).toEqual([`wk`, `5h`]);
    expect([...el.querySelectorAll(`[aria-hidden="true"] .tabular-nums`)].map((node) => node.textContent?.trim())).toEqual([`13%`, `88%`]);
});

it(`draws unknown-length windows without a weekly token beside nested family lanes`, () => {
    const THIRD_PARTY = { id: GOOGLE_THIRD_PARTY_GROUP, label: `Claude and GPT models`, gates: { models: [`claude`, `gpt`] } };
    const GEMINI = { id: GOOGLE_GEMINI_GROUP, label: `Gemini models`, gates: { models: [`gemini`] } };
    const el = mount([], {
        ...NO_ROUTED,
        gemini: [
            {
                name: `g-1`,
                label: `one@gmail.com`,
                usage: {
                    measuredAt: MEASURED_AT,
                    groups: allowanceGroups([
                        { group: THIRD_PARTY, periodSeconds: WEEK, utilization: 25 },
                        { group: THIRD_PARTY, periodSeconds: 5 * HOUR, utilization: 40 },
                        { group: GEMINI, utilization: 10 },
                    ]),
                },
            },
        ],
    });

    expect(lanes(el)).toEqual([`wk · Claude and GPT`, `5h`, `Gemini models`]);
    expect(barWidths(el)).toEqual([`75%`, `60%`, `90%`]);
});

it(`paints a session capped by its spent week neutral, not the green of spendable room`, () => {
    const THIRD_PARTY = { id: GOOGLE_THIRD_PARTY_GROUP, label: `Claude and GPT models`, gates: { models: [`claude`, `gpt`] } };
    const GEMINI = { id: GOOGLE_GEMINI_GROUP, label: `Gemini models`, gates: { models: [`gemini`] } };
    const el = mount([], {
        ...NO_ROUTED,
        gemini: [
            {
                name: `g-1`,
                label: `one@gmail.com`,
                usage: {
                    measuredAt: MEASURED_AT,
                    groups: allowanceGroups([
                        { group: THIRD_PARTY, periodSeconds: WEEK, utilization: 100, resetsAt: NOW_SECONDS + 400_000 },
                        { group: THIRD_PARTY, periodSeconds: 5 * HOUR, utilization: 0, resetsAt: NOW_SECONDS + 3_600 },
                        { group: GEMINI, periodSeconds: WEEK, utilization: 20, resetsAt: NOW_SECONDS + 500_000 },
                    ]),
                },
            },
        ],
    });

    const bars = [...el.querySelectorAll<HTMLElement>(`.ui-meter-fill`)];
    expect(bars.map((bar) => bar.style.width)).toEqual([`0%`, `100%`, `80%`]);
    expect(bars[1]?.className).toContain(`text-subtle`);
    expect(bars[1]?.className).not.toContain(`text-success`);
    expect(bars[1]?.style.color).toBe(`var(--color-subtle)`);
    expect(lanes(el)).toContain(`5h`);
    // The holder's reset is the only useful date; the child's earlier one cannot reopen it.
    expect(drawn(el)).not.toContain(`in 1h`);
    expect(spoken(el).join(` `)).toContain(`unusable until`);
});

it(`displays remaining minutes on 5h window and remaining time on weekly window when not exhausted`, () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const el = mount([
        {
            id: `a`,
            label: `first@example.com`,
            usage: {
                measuredAt: MEASURED_AT,
                groups: allowanceGroups([
                    { group: { id: PLAN_GROUP, gates: `all` }, periodSeconds: 5 * HOUR, utilization: 87, resetsAt: nowSec + 45 * 60 },
                    { group: { id: PLAN_GROUP, gates: `all` }, periodSeconds: WEEK, utilization: 61, resetsAt: nowSec + 3 * 86_400 },
                ]),
            },
        },
    ]);

    // The flex gap spaces figure and reset, so the text runs them together; only the words matter here.
    expect(drawn(el).replace(/\s+/gu, ` `)).toContain(`13%· in 45m`);
    expect(drawn(el).replace(/\s+/gu, ` `)).toContain(`39%· in 3d`);
});

it(`collapses unmeasured providers to title row and groups them together`, () => {
    const el = mount([], { ...NO_ROUTED, kimi: [{ name: `kimi-1`, label: `kimi` }] }, [{ id: `cursor-1`, label: `cursor` }]);

    expect(drawn(el)).toContain(`Cursor`);
    expect(drawn(el)).toContain(`no published limits`);
    expect(drawn(el)).toContain(`Kimi Code`);
    expect(drawn(el)).toContain(`no reading yet`);
    expect(el.textContent).not.toContain(`most room`);
});

it(`does not render 'most room' row for pooled providers`, () => {
    const el = mount([], {
        ...NO_ROUTED,
        gemini: [
            {
                name: `gemini-1`,
                label: `one@gmail.com`,
                usage: weeklyUsage(40),
            },
            {
                name: `gemini-2`,
                label: `two@gmail.com`,
                usage: weeklyUsage(70),
            },
        ],
    });

    expect(el.textContent).not.toContain(`most room`);
    // The pool's mean use, (40+70)/2, not the roomier account's 60% left.
    expect(barWidths(el)).toEqual([`45%`]);
});

// The age beside the refresh control is the OLDEST reading on the rail, so one account the provider will not re-read
// pins it however often the button is pressed: the press worked, every other account moved, and the one number a
// reader was watching did not. Silence there is what made the control read as broken.
it(`says which reading the last press could not take, and when it can`, () => {
    heldAccounts.value = [{ provider: `claude`, account: `a`, resumesAt: HELD_UNTIL }];
    const el = mount([
        {
            id: `a`,
            label: `first@example.com`,
            usage: weeklyUsage(60, undefined, Date.now() - 10 * 3_600_000),
        },
    ]);

    // Named, in the words of what was refused: a re-read, never the plan limit this whole column is about.
    expect(el.textContent).toContain(`Can't re-read first@example.com yet`);
    expect(el.textContent).toContain(`retry ${formatReset(HELD_UNTIL)}`);
});

// A lost seat is not a reading waiting to be retaken: the rail names it by what is missing, so a stay-away on its reads
// explains no number on screen, and the fix is the organisation's, not the Agent tab's sign-in.
it(`names a lost seat by who can fix it, and says nothing about re-reading it`, () => {
    heldAccounts.value = [{ provider: `claude`, account: `a`, resumesAt: HELD_UNTIL }];
    const el = mount([
        {
            id: `a`,
            label: `team@example.com`,
            seatRefusal: `Your organization has disabled Claude subscription access for Claude Code`,
            usage: weeklyUsage(72, undefined, Date.now() - 10 * 3_600_000),
        },
        {
            id: `b`,
            label: `own@example.com`,
            usage: weeklyUsage(24),
        },
    ]);

    expect(el.textContent).toContain(`1 can't serve`);
    expect(el.textContent).toContain(`no seat`);
    expect(el.textContent).toContain(`ask an org admin for a seat`);
    expect(el.textContent).not.toContain(`reconnect on the Agent tab`);
    expect(el.textContent).not.toContain(`Can't re-read`);
    expect(barWidths(el)).toEqual([`76%`]);
});

// A held account this window has no row for (a provider it hasn't listed) still explains a number that didn't move,
// so it is counted rather than dropped for want of a name.
it(`counts a held reading it cannot name`, () => {
    heldAccounts.value = [
        { provider: `claude`, account: `a`, resumesAt: HELD_UNTIL },
        { provider: `claude`, account: `gone`, resumesAt: HELD_UNTIL + 300 },
    ];
    const el = mount([{ id: `a`, label: `first@example.com`, usage: { measuredAt: MEASURED_AT, groups: [] } }]);

    expect(el.textContent).toContain(`Can't re-read 2 accounts yet`);
    // The soonest of them, since that is when any of this can change.
    expect(el.textContent).toContain(`retry ${formatReset(HELD_UNTIL)}`);
});

// Nothing held means nothing said: a press that read everything leaves the rail as it was.
it(`says nothing about held readings when the press read everything`, () => {
    const el = mount([
        {
            id: `a`,
            label: `first@example.com`,
            usage: weeklyUsage(60),
        },
    ]);

    expect(el.textContent).not.toContain(`Can't re-read`);
});

// A park the clock has passed says nothing about now: the next trigger reads that account, so restating it would
// leave a sentence on the rail that outlives the thing it describes.
it(`drops a held reading once its retry instant has passed`, () => {
    heldAccounts.value = [{ provider: `claude`, account: `a`, resumesAt: Math.floor(Date.now() / 1000) - 60 }];
    const el = mount([
        {
            id: `a`,
            label: `first@example.com`,
            usage: weeklyUsage(60),
        },
    ]);

    expect(el.textContent).not.toContain(`Can't re-read`);
});

// A re-read used to swap every bar and figure in one frame, so the reader couldn't see which lane moved or by how
// much. Now the bar drains to its new length, and what was just spent stays behind as a faint trail until it settles.
it(`moves a lane to a new reading and leaves the spent part as a trail that then drains`, async () => {
    const gemini = (utilization: number): TranslatorAccounts => ({
        ...NO_ROUTED,
        gemini: [{ name: `g-1`, label: `one@gmail.com`, usage: weeklyUsage(utilization) }],
    });
    // Frames painted by hand at stamps the test names. On the real clock a loaded runner's 200 ms sleep could come back
    // before the lane's first frame or after its drain, with no trail on screen either way (desktop-check in run
    // 36709287326); the lane times itself from its first frame's stamp, so these are the same moments, held still.
    let frame: FrameRequestCallback | undefined;
    stubGlobal(`requestAnimationFrame`, (callback: FrameRequestCallback) => {
        frame = callback;
        return 1;
    });
    stubGlobal(`cancelAnimationFrame`, () => {
        frame = undefined;
    });
    const paintAt = async (stamp: number): Promise<void> => {
        const next = frame;
        frame = undefined;
        next?.(stamp);
        await nextTick();
    };
    const el = mount([], gemini(40));
    // First paint is the reading itself: nothing changed, so nothing moves and nothing trails.
    expect(barWidths(el)).toEqual([`60%`]);
    expect(el.querySelector(`[data-meter-trail]`)).toBeNull();

    translatorAccounts.value = gemini(70);
    await waitFor(() => expect(typeof frame).toBe(`function`));
    await paintAt(0);
    await paintAt(200);
    // Mid-move: the trail holds the old length while the bar is on its way down.
    expect(el.querySelector<HTMLElement>(`[data-meter-trail]`)?.style.width).toBe(`60%`);
    const moving = barWidths(el).find((width) => width !== `60%`);
    expect(Number.parseFloat(moving ?? ``)).toBeGreaterThan(30);
    expect(Number.parseFloat(moving ?? ``)).toBeLessThan(60);

    await paintAt(2_000);
    expect(frame).toBeUndefined();
    expect(barWidths(el)).toEqual([`30%`]);
    expect(el.querySelector(`[data-meter-trail]`)).toBeNull();
    expect(drawn(el)).toContain(`30%`);
});

// The chat beside the rail is spending one of these accounts; the reader should not have to match an address to find it,
// and the composer's own chip steps aside only while that row is drawn with its figures.
it(`marks the account the chat beside it runs on, and tells the panel it is saying that allowance`, async () => {
    const { provideRailCarries, useRailCarries } = await import("./railCarries");
    const { defineComponent } = await import("vue");
    const week = (utilization: number) => weeklyUsage(utilization);
    providerAccounts.value = {
        claude: [claude({ id: `a`, label: `a@example.com`, usage: week(10) }), claude({ id: `b`, label: `b@example.com`, usage: week(40) })],
    };
    translatorAccounts.value = NO_ROUTED;
    accountsLoaded.value = true;
    // What a pane under the same panel reads: ChatPaneStatus hides its chip on exactly this value.
    const Pane = defineComponent({
        setup() {
            const carried = useRailCarries();
            return () => h(`span`, { "data-carried": carried.value ?? `` });
        },
    });
    const conversation = chatOn(`b`);
    const Panel = defineComponent({
        setup() {
            provideRailCarries(() => true);
            return () => [h(ChatCapacityRail, { conversation }), h(Pane)];
        },
    });
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(Panel) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    await nextTick();

    const marked = [...el.querySelectorAll<HTMLElement>(`[data-mine]`)];
    expect(marked.map((row) => row.textContent?.includes(`b@example.com`) && row.textContent.includes(`This chat`))).toEqual([true]);
    // Seen as the row's plate, never as words beside the name.
    expect(visible(el)).not.toContain(`This chat`);
    expect(spoken(el).some((line) => line.startsWith(`This chat · b@example.com`))).toBe(true);
    expect(el.querySelector(`[data-carried]`)?.getAttribute(`data-carried`)).toBe(`claude:b`);
});

// A lone account's row has no title line, and the pick must not grow it one: that would move the lanes.
it(`keeps an unnamed picked row's lanes put`, async () => {
    providerAccounts.value = {
        claude: [
            claude({
                id: `a`,
                label: `only@example.com`,
                usage: { measuredAt: MEASURED_AT, groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: `all` }, periodSeconds: WEEK, utilization: 30 }]) },
            }),
        ],
    };
    translatorAccounts.value = NO_ROUTED;
    accountsLoaded.value = true;
    const el = document.createElement(`div`);
    document.body.append(el);
    const conversation = chatOn(`a`);
    app = createApp({ render: () => h(ChatCapacityRail, { conversation }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    await nextTick();

    const marked = el.querySelector<HTMLElement>(`[data-mine]`);
    expect(marked).not.toBeNull();
    expect(marked?.querySelector(`[data-select-title]`)).toBeNull();
    expect(visible(el)).not.toContain(`This chat`);
    expect(spoken(el)).toContain(`This chat`);
});

// Under a Finished lane scrolling past its window (the board's corner, Agents.vue), the column gives the cards its height:
// one row with each provider's room, opened in place by a press, folded again by its chevron or by the next fold.
it(`folds to one row of figures while what it stands under needs the height, and opens in place`, async () => {
    const { ref } = await import("vue");
    const week = (utilization: number) => weeklyUsage(utilization);
    providerAccounts.value = {
        claude: [claude({ id: `a`, label: `a@example.com`, usage: week(38) }), claude({ id: `b`, label: `b@example.com`, usage: week(90) })],
    };
    translatorAccounts.value = NO_ROUTED;
    accountsLoaded.value = true;
    const fold = ref(true);
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(ChatCapacityRail, { fold: fold.value }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    await nextTick();

    // The roomiest account's figure, no bars, no account names; the press says the same in words.
    const glance = el.querySelector<HTMLElement>(`[data-capacity-glance]`);
    expect(glance?.textContent).not.toContain(`Usage left`);
    expect(glance?.textContent).toContain(`62%`);
    expect(barWidths(el)).toEqual([]);
    expect(el.textContent).not.toContain(`a@example.com`);
    const press = glance?.querySelector<HTMLButtonElement>(`button[aria-expanded="false"]`);
    expect(press?.getAttribute(`aria-label`)).toBe(`Usage left: Claude Code 62% left`);

    press?.click();
    await nextTick();
    expect(el.querySelector(`[data-capacity-glance]`)).toBeNull();
    expect(barWidths(el).length).toBeGreaterThan(0);
    el.querySelector<HTMLButtonElement>(`button[aria-expanded="true"]`)?.click();
    await nextTick();
    expect(el.querySelector(`[data-capacity-glance]`)).not.toBeNull();

    // Opened, then the room comes back: it is the whole column with no fold control; the next crowding folds it again.
    el.querySelector<HTMLButtonElement>(`[data-capacity-glance] button`)?.click();
    fold.value = false;
    await nextTick();
    expect(el.querySelector(`button[aria-expanded]`)).toBeNull();
    fold.value = true;
    await nextTick();
    expect(el.querySelector(`[data-capacity-glance]`)).not.toBeNull();
});

// Beside a chat the rows are a list to pick from: the picker's own accounts, over every provider at once.
describe(`a row pressed beside a chat`, () => {
    const beside = async (conversation: InstanceType<typeof Conversation>): Promise<HTMLElement> => {
        providerAccounts.value = {
            claude: [claude({ id: `a`, label: `a@example.com`, usage: weeklyUsage(10) }), claude({ id: `b`, label: `b@example.com`, usage: weeklyUsage(40) })],
        };
        translatorAccounts.value = { ...NO_ROUTED, gemini: [{ name: `g`, label: `g@example.com`, usage: weeklyUsage(20) }] };
        accountsLoaded.value = true;
        const el = document.createElement(`div`);
        document.body.append(el);
        app = createApp({ render: () => h(ChatCapacityRail, { conversation }) });
        app.component(`Icon`, IconStub);
        app.directive(`tooltip`, {});
        app.mount(el);
        await nextTick();
        return el;
    };
    const rowOf = (el: HTMLElement, name: string): HTMLButtonElement | undefined =>
        [...el.querySelectorAll<HTMLButtonElement>(`button[data-account-pick]`)].find((row) => row.getAttribute(`aria-label`)?.includes(name));
    const current = (el: HTMLElement): (string | null)[] => [...el.querySelectorAll(`[aria-current="true"]`)].map((row) => row.getAttribute(`aria-label`));

    it(`moves the mark and the chat's next turn to it, whichever provider it is`, async () => {
        const conversation = chatOn(`a`);
        const el = await beside(conversation);
        expect(current(el)).toEqual([expect.stringContaining(`a@example.com`)]);

        rowOf(el, `b@example.com`)?.click();
        await nextTick();
        expect(conversation.selection.account.value).toBe(`b`);
        expect(current(el)).toEqual([expect.stringContaining(`b@example.com`)]);

        // A lone subscription's row has no name of its own, so the press is named by its provider.
        rowOf(el, `Google`)?.click();
        await waitFor(() => expect(conversation.selection.provider.value).toBe(`gemini`));
        await nextTick();
        expect(current(el)).toEqual([expect.stringMatching(/^Google · This chat/)]);
    });

    it(`waits, saying so, while the chat's turn is running, and leaves the row's figures at full strength`, async () => {
        const conversation = chatOn(`a`);
        const el = await beside(conversation);
        runningTurn(conversation.turn);
        await nextTick();

        const row = rowOf(el, `b@example.com`);
        expect(row?.getAttribute(`aria-disabled`)).toBe(`true`);
        expect(row?.getAttribute(`aria-label`)).toContain(`Pick another account once this turn ends`);
        expect(row?.classList.contains(`ui-off`)).toBe(false);
        row?.click();
        await nextTick();
        expect(conversation.selection.account.value).toBe(`a`);
        // The row it is already on has nothing to wait for.
        expect(el.querySelector(`[aria-current="true"]`)?.hasAttribute(`aria-disabled`)).toBe(false);
    });

    it(`keeps the caret where it was, in the message or the open picker's search`, async () => {
        const el = await beside(chatOn(`a`));
        const down = new MouseEvent(`mousedown`, { bubbles: true, cancelable: true });
        rowOf(el, `b@example.com`)?.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
    });

    it(`is a reading alone where the chat is not the reader's to pick for`, async () => {
        const conversation = chatOn(`a`);
        // Another member's private chat, shown to the reader for a day: they may read it, and nothing they press writes into it.
        registry.value = [{ ...CARD, seal: { via: `grant`, until: Date.now() + 60_000 } }];
        const el = await beside(conversation);
        expect(el.querySelectorAll(`[data-account-pick]`)).toHaveLength(0);
        // Still marked: whose allowance the chat spends is worth reading either way.
        expect(el.querySelectorAll(`[data-mine]`)).toHaveLength(1);

        registry.value = [CARD];
        await nextTick();
        expect(el.querySelectorAll(`button[data-account-pick]`)).toHaveLength(3);
        // Another sandbox's chat spends none of these accounts: no mark, and nothing to press.
        conversation.box.value = `sb-elsewhere`;
        await nextTick();
        expect(el.querySelectorAll(`[data-account-pick], [data-mine]`)).toHaveLength(0);
    });
});
