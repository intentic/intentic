import type { AccountUsage, ProviderRefusal, TranslatorAccounts, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { AccountUsageWireSchema } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import {
    allowanceGroups,
    GOOGLE_GEMINI_GROUP,
    GOOGLE_THIRD_PARTY_GROUP,
    type GroupSpec,
    legacyUsage,
    PLAN_GROUP,
    readingHeadroom,
    type ServiceFacts,
    serviceState,
    serviceStates,
    windowById,
    windowsOf,
} from "@intentic/sandbox-contract/models/plan-pools";
import { providerAccounts, providerRefusals, translatorAccounts, usageByAccount } from "../providerAccounts";
import {
    accountFacts,
    accountState,
    bindingWindow,
    formatAge,
    formatRemaining,
    formatReset,
    formatResetSoonOrAt,
    formatWait,
    headroomFigure,
    isStale,
    liveUsage,
    modelCapacity,
    meterFill,
    meterTint,
    meterTrack,
    modelAllowance,
    orderedWindows,
    planLimitBand,
    planLimitBandTint,
    planLimitGroups,
    type PlanLimitPool,
    type PlanLimitRow,
    planLimitRows,
    planLimitSummary,
    type PlanHeadroom,
    planHeadroom,
    poolGroups,
    poolPeriod,
    poolScope,
    refusalFor,
    refusalNote,
    remainingPercent,
    usagePercent,
    usageStatusFor,
    usageTone,
    usageWindowLabel,
    walkPools,
} from "./usageStatus";
import { usageDetail } from "./usageNotes";

const HOUR = 3_600;
const WEEK = 7 * 86_400;
const PLAN: GroupSpec = { id: PLAN_GROUP, gates: `all` };
const THIRD_PARTY: GroupSpec = { id: GOOGLE_THIRD_PARTY_GROUP, label: `Claude and GPT models`, gates: { models: [`claude`, `gpt`] } };
const GEMINI_GROUP: GroupSpec = { id: GOOGLE_GEMINI_GROUP, label: `Gemini models`, gates: { models: [`gemini`] } };

const window = (over: Partial<UsageWindow> = {}): UsageWindow => ({ id: `plan:7d`, periodSeconds: WEEK, utilization: 42.4, gates: `all`, ...over });
const planUsage = (windows: readonly UsageWindow[], over: Partial<AccountUsage> = {}): AccountUsage => ({
    groups: windows.length === 0 ? [] : [{ id: PLAN_GROUP, gates: `all`, windows: [...windows] }],
    measuredAt: 0,
    ...over,
});
const usage = (over: Partial<AccountUsage> = {}): AccountUsage => planUsage([window()], over);
// The instant a test judged at the real clock lays its readings and refusals after, a minute before that clock: the rule
// takes every reading as it stands when asked (usageAt), so one measured near epoch 0 has long since lapsed.
const T = Date.now() - 60_000;
// One account as a refusal is judged against: its reading's age and fill, and whether its sign-in still renews.
const facts = (over: { account?: string; measuredAt?: number; percent?: number; needsReauth?: boolean } = {}): ServiceFacts => {
    const { account = `a`, measuredAt = 2_000, percent = 3, needsReauth = false } = over;
    return { account, needsReauth, usage: { measuredAt, groups: [{ id: PLAN_GROUP, gates: `all`, windows: [window({ utilization: percent })] }] } };
};
// Unwraps planHeadroom since these tests always have a reading; the undefined case is tested separately below.
const headroom = (over: Partial<AccountUsage> = {}): PlanHeadroom => {
    const projected = planHeadroom(usage(over));
    if (projected === undefined) {
        throw new Error(`a measured account always projects`);
    }
    return projected;
};

describe(`usageWindowLabel`, () => {
    it(`keeps every pool distinguishable by stated length and scope, folding them is the bug it exists to prevent`, () => {
        const cases: readonly { readonly win: UsageWindow; readonly group?: GroupSpec }[] = [
            { win: window({ id: `plan:5h`, periodSeconds: 5 * HOUR }), group: PLAN },
            { win: window({ id: `plan:7d`, periodSeconds: WEEK }), group: PLAN },
            { win: window({ id: `plan:7d:opus`, periodSeconds: WEEK, gates: { models: [`opus`] } }), group: PLAN },
            { win: window({ id: `seven_day_oauth_apps`, periodSeconds: WEEK, gates: `none` }) },
        ];
        const labels = cases.map(({ win, group }) => usageWindowLabel(win, group));
        expect(new Set(labels).size).toBe(cases.length);
        expect(labels[0]).toContain(`5-hour`);
        expect(labels[1]).toContain(`Weekly`);
        expect(labels[2]).toContain(`Opus`);
        expect(labels[3]).toContain(`third-party`);
    });

    it(`prefers the provider's own name for a per-model pool`, () => {
        expect(usageWindowLabel(window({ id: `plan:7d:fable`, label: `Fable`, gates: { models: [`Fable`] } }), PLAN)).toBe(`Weekly · Fable`);
    });

    it(`uses a non-Claude provider's complete label without incorrectly calling it weekly`, () => {
        expect(
            usageWindowLabel(window({ id: `gemini:5h`, label: `Gemini Pro · 5-hour`, periodSeconds: 5 * HOUR, gates: { models: [`gemini`] } }), GEMINI_GROUP),
        ).toBe(`Gemini Pro · 5-hour`);
    });

    it(`names an unknown-length window by its group or id without inventing a period`, () => {
        expect(usageWindowLabel(window({ id: `gemini`, periodSeconds: undefined, gates: { models: [`gemini`] } }), GEMINI_GROUP)).toBe(`Gemini models`);
        expect(usageWindowLabel(window({ id: `thirty_day_experimental`, periodSeconds: undefined }))).toBe(`thirty_day_experimental`);
    });

    it(`names monthly and non-plan 5-hour windows from stated periodSeconds and group`, () => {
        expect(usageWindowLabel(window({ id: `plan:1mo`, periodSeconds: 30 * 86_400 }), PLAN)).toBe(`Monthly · all models`);
        expect(usageWindowLabel(window({ id: `3p:5h`, periodSeconds: 5 * HOUR, gates: THIRD_PARTY.gates }), THIRD_PARTY)).toBe(
            `5-hour · Claude and GPT models`,
        );
    });
});

describe(`poolPeriod and poolScope`, () => {
    it(`reads window length strictly from stated periodSeconds and never guesses off words`, () => {
        expect(poolPeriod({ periodSeconds: 5 * HOUR })).toEqual({ seconds: 5 * HOUR, short: `5h` });
        expect(poolPeriod({ periodSeconds: WEEK })).toEqual({ seconds: WEEK, short: `wk` });
        expect(poolPeriod({ periodSeconds: undefined })).toBeUndefined();
    });

    it(`reads scope from group label, window slice name, or model gates without word-splitting`, () => {
        expect(poolScope({ group: `plan`, gates: `all` })).toBeUndefined();
        expect(poolScope({ group: `plan`, name: `Fable`, gates: { models: [`Fable`] }, groupGates: `all` })).toBe(`Fable`);
        expect(poolScope({ group: `plan`, gates: { models: [`opus`] }, groupGates: `all` })).toBe(`Opus`);
        expect(
            poolScope({
                group: GOOGLE_THIRD_PARTY_GROUP,
                groupLabel: `Claude and GPT models`,
                name: `Claude and GPT models · Weekly Limit`,
                gates: THIRD_PARTY.gates,
                groupGates: THIRD_PARTY.gates,
            }),
        ).toBe(`Claude and GPT`);
    });
});

describe(`orderedWindows`, () => {
    it(`puts the broad weekly ceiling first, with children nested under within ordered longest first`, () => {
        const ordered = orderedWindows({
            measuredAt: 0,
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: WEEK, label: `Fable`, gates: { models: [`Fable`] }, utilization: 10 },
                { group: PLAN, periodSeconds: WEEK, gates: { models: [`opus`] }, utilization: 20 },
                { group: PLAN, periodSeconds: WEEK, utilization: 30 },
                { group: PLAN, periodSeconds: 5 * HOUR, utilization: 40 },
            ]),
        });
        expect(ordered.map((entry) => entry.id)).toEqual([`plan:7d`, `plan:7d:fable`, `plan:7d:opus`, `plan:5h`]);
    });
});

describe(`bindingWindow`, () => {
    it(`is the FULLEST pool, the account is as constrained as its tightest allowance`, () => {
        const picked = bindingWindow(
            planUsage([window({ id: `plan:5h`, periodSeconds: 5 * HOUR, utilization: 12 }), window({ id: `plan:7d`, utilization: 98 })]),
        );
        expect(picked?.id).toBe(`plan:7d`);
    });

    it(`is the fullest pool the MODEL spends when the surface knows one: a spent Opus slice is not Haiku's ceiling`, () => {
        const reading = planUsage([
            window({ id: `plan:7d`, utilization: 30 }),
            window({ id: `plan:7d:opus`, within: `plan:7d`, label: `Opus`, utilization: 100, gates: { models: [`Opus`] } }),
        ]);
        expect(bindingWindow(reading, { id: `claude-haiku-4-5` })?.id).toBe(`plan:7d`);
        expect(bindingWindow(reading, { id: `claude-opus-4-6` })?.id).toBe(`plan:7d:opus`);
        expect(usagePercent(reading, { id: `claude-haiku-4-5` })).toBe(30);
        expect(readingHeadroom(reading, { id: `claude-haiku-4-5` }).kind).toBe(`ready`);
        expect(readingHeadroom(reading, { id: `claude-opus-4-6` }).kind).toBe(`spent`);
    });

    it(`is undefined when no pool was reported, so a row reads unknown rather than 0%`, () => {
        expect(bindingWindow(undefined)).toBeUndefined();
        expect(bindingWindow(planUsage([]))).toBeUndefined();
    });
});

describe(`usagePercent`, () => {
    it(`preserves the binding pool's utilization, including its last fraction of a percent`, () => {
        expect(usagePercent(planUsage([window({ utilization: 42.4 })]))).toBe(42.4);
        expect(usagePercent(planUsage([window({ utilization: 99.9999 })]))).toBe(99.9999);
        expect(usagePercent(planUsage([window({ utilization: 0 })]))).toBe(0);
    });

    it(`is undefined when nothing was measured`, () => {
        expect(usagePercent(undefined)).toBeUndefined();
        expect(usagePercent(planUsage([]))).toBeUndefined();
    });
});

// The words are CLDR's since the interface learned five languages: `timeAgo` is Intl.RelativeTimeFormat, so the
// minute/hour/day forms are byte-identical to the hand-written ones they replaced, and the under-a-minute label is
// "now" rather than "just now" — the word every language has for a zero-length age.
describe(`formatAge`, () => {
    const now = 1_000_000_000_000;
    it(`coarsens the snapshot's age so a persisted reading never reads as live`, () => {
        expect(formatAge(now - 30_000, now)).toBe(`now`);
        expect(formatAge(now - 15 * 60_000, now)).toBe(`15m ago`);
        expect(formatAge(now - 3 * 3_600_000, now)).toBe(`3h ago`);
        expect(formatAge(now - 2 * 86_400_000, now)).toBe(`2d ago`);
    });
    it(`never overstates how fresh a reading is`, () => {
        expect(formatAge(now - 119 * 60_000, now)).toBe(`1h ago`);
        expect(formatAge(now - 59_000, now)).toBe(`now`);
    });
});

describe(`isStale / formatRemaining`, () => {
    const now = 1_000_000_000_000;
    it(`states what is left, and turns an overtaken reading into a ceiling rather than a figure`, () => {
        expect(isStale(usage({ measuredAt: now - 60_000 }), now)).toBe(false);
        expect(isStale(usage({ measuredAt: now - 8 * 3_600_000 }), now)).toBe(true);
        expect(formatRemaining(98, false)).toBe(`2% left`);
        expect(formatRemaining(98, true)).toBe(`≤2% left`);
        expect(formatRemaining(0, false)).toBe(`100% left`);
    });

    it(`never marks a spent pool as a ceiling, however old the reading is`, () => {
        expect(formatRemaining(100, true)).toBe(`0% left`);
        expect(formatRemaining(99, true)).toBe(`≤1% left`);
    });

    it(`distinguishes a positive remainder below one percent from an exhausted allowance`, () => {
        expect(formatRemaining(99.1, false)).toBe(`<1% left`);
        expect(formatRemaining(99.5, false)).toBe(`<1% left`);
        expect(formatRemaining(99.9999, false)).toBe(`<1% left`);
        expect(formatRemaining(99.9999, true)).toBe(`<1% left`);
        expect(formatRemaining(42.4, false)).toBe(`58% left`);
    });

    it(`never reads past either end of the allowance`, () => {
        expect(remainingPercent(104)).toBe(0);
        expect(remainingPercent(-3)).toBe(100);
    });
});

// The bar drains: its fill is what is left. A pool on its last percent keeps a sliver, a spent one draws none and tints
// its track instead, since an empty neutral track is what a missing reading looks like.
describe(`meterFill / meterTrack`, () => {
    it(`fills with what is left`, () => {
        expect(meterFill(0)).toBe(100);
        expect(meterFill(28)).toBe(72);
    });

    it(`keeps a sliver for a pool that is nearly, but not quite, spent`, () => {
        expect(meterFill(99)).toBe(2);
        expect(meterFill(99, 5)).toBe(5);
    });

    it(`holds the healthy green while half or more is left: plenty is not news`, () => {
        expect(meterTint(0)).toEqual({});
        expect(meterTint(50)).toEqual({});
        expect(usageTone(50)).toBe(`text-success`);
    });

    it(`turns green to amber, then amber to red, as the last half drains`, () => {
        // 35% left: halfway from green to amber.
        expect(meterTint(65).color).toBe(`color-mix(in oklch, var(--color-warning) 50%, var(--color-success))`);
        // 20% left: fully amber, where the turn toward red starts.
        expect(meterTint(80).color).toBe(`color-mix(in oklch, var(--color-warning) 100%, var(--color-success))`);
        // 5% left: nearly the spent red, but not it, so a pool on its last turns never reads as spent.
        expect(meterTint(95).color).toBe(`color-mix(in oklch, var(--color-danger) 75%, var(--color-warning))`);
        expect(meterTint(100).color).toBe(`color-mix(in oklch, var(--color-danger) 100%, var(--color-warning))`);
    });

    it(`draws the tight band in a tight bar's own colour, never the spent red`, () => {
        expect(planLimitBandTint(`tight`).color).toContain(`var(--color-warning)`);
        expect(planLimitBandTint(`tight`)).not.toEqual(meterTint(100));
        expect(planLimitBandTint(`room`)).toEqual({});
    });

    it(`draws a spent pool as an empty, tinted track, distinct from one with room`, () => {
        expect(meterFill(100)).toBe(0);
        expect(meterTrack(100)).toContain(`danger`);
        expect(meterTrack(99)).not.toContain(`danger`);
    });
});

// Sentence a screen reader hears instead of the card (UsageMeter.vue draws the sighted list of meters). Pins
// that the spoken version still carries every fact the card shows.
describe(`usageDetail`, () => {
    it(`lists EVERY pool, because which one is binding is what a single number can't say`, () => {
        const measuredAt = Date.now();
        const projected = headroom({
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: 5 * HOUR, utilization: 12 },
                { group: PLAN, periodSeconds: WEEK, utilization: 98 },
            ]),
            measuredAt,
        });
        const detail = usageDetail(projected);
        for (const pool of projected.pools) {
            expect(detail).toContain(`${pool.label} ${formatRemaining(pool.percent, projected.stale)}`);
        }
        expect(detail).toContain(formatAge(measuredAt));
        expect(detail).toContain(`88% left`);
        expect(detail).toContain(`2% left`);
    });

    it(`names each pool's reset beside its figure, "wait 20 minutes" and "wait until Thursday" are different answers`, () => {
        const resetsAt = 1_700_000_000;
        const measuredAt = Date.now();
        const projected = headroom({
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: 5 * HOUR, utilization: 91, resetsAt },
                { group: PLAN, periodSeconds: WEEK, utilization: 40 },
            ]),
            measuredAt,
        });
        const detail = usageDetail(projected);
        expect(detail).toContain(formatReset(resetsAt));
        expect(detail).toContain(`9% left`);
        expect(detail).toContain(`60% left`);
        expect(detail).toContain(formatAge(measuredAt));
    });

    it(`says a pool whose window closed since it was read reset then, rather than naming a reset that has passed`, () => {
        const lapsedAt = 1_700_000_000;
        const projected = headroom({
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: 5 * HOUR, utilization: 0, lapsedAt },
                { group: PLAN, periodSeconds: WEEK, utilization: 40, resetsAt: lapsedAt + 86_400 },
            ]),
            measuredAt: Date.now(),
        });
        expect(projected.pools.find((pool) => pool.id === `plan:5h`)?.lapsedAt).toBe(lapsedAt);
        expect(usageDetail(projected)).toContain(`(reset ${formatReset(lapsedAt)}, not re-read since)`);
        expect(usageDetail(projected)).toContain(`(resets ${formatReset(lapsedAt + 86_400)})`);
    });

    it(`marks every figure as a ceiling once the reading is old enough to have been overtaken elsewhere`, () => {
        const measuredAt = Date.now() - 8 * 3_600_000;
        const projected = headroom({ groups: allowanceGroups([{ group: PLAN, periodSeconds: WEEK, utilization: 1 }]), measuredAt });
        const detail = usageDetail(projected);
        expect(detail).toContain(`≤99% left`);
        expect(detail).toContain(usageWindowLabel(window({ id: `plan:7d` }), PLAN));
        expect(detail).toContain(formatAge(measuredAt));
    });
});

// A weekday only names an instant while there is one of it ahead. A monthly pool's reset printed as "Tue 11:59" is the
// bug this closes: it reads as two days out when it is a month.
describe(`formatReset`, () => {
    const now = Date.UTC(2026, 8, 20, 12, 0, 0);

    it(`names the weekday for a reset inside the coming week`, () => {
        const reset = Math.round((now + 2 * 86_400_000) / 1000);
        const printed = formatReset(reset, now);
        expect(printed).toMatch(/^[A-Za-z]{3}\s/u);
        expect(printed).not.toMatch(/\d+,/u);
    });

    it(`names the date once the reset is past the coming week, so a monthly pool stops reading as two days away`, () => {
        const at = now + 30 * 86_400_000;
        const printed = formatReset(Math.round(at / 1000), now);
        // The month and day are READ OFF the instant in the runner's own zone, not spelled out: `formatWhen` draws it
        // on the reader's clock, so an instant 30 days on is "Oct 20" in Europe and "Oct 21" at UTC+14. Both are
        // right, and hardcoding either makes this test pass only where its author sat.
        const expected = new Intl.DateTimeFormat(`en`, { month: `short`, day: `numeric` }).formatToParts(at);
        expect(printed).toContain(expected.find((part) => part.type === `month`)!.value);
        expect(printed).toContain(expected.find((part) => part.type === `day`)!.value);
        // The claim that actually distinguishes this case from the one above: a date, not a weekday.
        expect(printed).toMatch(/\d+,/u);
    });
});

// Outage retry's wait: seconds to minutes out, where a wall clock would misreport. Deliberately coarse —
// the daemon's own schedule has jitter.
describe(`formatWait`, () => {
    const now = 1_000_000_000;

    it(`reads as seconds for a short wait, rounded so it never looks second-accurate`, () => {
        expect(formatWait(now / 1000 + 30, now)).toBe(`about 30s`);
        expect(formatWait(now / 1000 + 32, now)).toBe(`about 30s`);
    });

    it(`switches to minutes once seconds stop being useful`, () => {
        expect(formatWait(now / 1000 + 300, now)).toBe(`about 5 min`);
        expect(formatWait(now / 1000 + 1_200, now)).toBe(`about 20 min`);
    });

    // A four-hour allowance reset read as "about 244 min" on the chat's own card: arithmetic a reader should not have
    // to do, beside a second line stating the same instant as a clock time.
    it(`carries units up to hours and days rather than stating four hours in minutes`, () => {
        expect(formatWait(now / 1000 + 244 * 60, now)).toBe(`about 4h`);
        expect(formatWait(now / 1000 + 270 * 60, now)).toBe(`about 4.5h`);
        expect(formatWait(now / 1000 + 20 * 3_600, now)).toBe(`about 20h`);
        expect(formatWait(now / 1000 + 7 * 24 * 3_600, now)).toBe(`about 7 days`);
    });

    it(`never counts backwards past zero, a due-but-unfired retry reads as imminent, not overdue`, () => {
        expect(formatWait(now / 1000 - 60, now)).toBe(`about 5s`);
    });
});

// The account row's ring and card. Pins the projection's meaning once, since the Agent tab, picker and
// composer all read it the same way.
describe(`planHeadroom`, () => {
    it(`renders no ring at all for an account nobody has measured`, () => {
        expect(planHeadroom(undefined)).toBeUndefined();
    });

    it(`reads a spent account as a full red ring rather than a healthy dot`, () => {
        const spent = headroom({ groups: allowanceGroups([{ group: GEMINI_GROUP, periodSeconds: WEEK, utilization: 100 }]) });
        expect(spent.percent).toBe(100);
        expect(spent.tone).toBe(`text-danger`);
    });

    it(`treats a fully reset account as 0%, not as unknown`, () => {
        const reset = headroom({ groups: [] });
        expect(reset.percent).toBe(0);
        expect(reset.tone).toBe(`text-success`);
        expect(reset.binding).toBeUndefined();
    });

    it(`carries every pool, with the one that bites first named as the binding one`, () => {
        const mixed = headroom({
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: 5 * HOUR, utilization: 12 },
                { group: PLAN, periodSeconds: WEEK, utilization: 91, resetsAt: 1_700_000_000 },
            ]),
        });
        expect(mixed.percent).toBe(91);
        expect(mixed.binding).toMatchObject({
            id: `plan:7d`,
            group: `plan`,
            label: `Weekly · all models`,
            percent: 91,
            resetsAt: 1_700_000_000,
            gates: `all`,
            depth: 0,
            capped: false,
        });
        expect(mixed.pools.map((pool) => pool.label)).toEqual([`Weekly · all models`, `5-hour session`]);
    });

    it.each([99.1, 99.5, 99.99, 99.9999])(`preserves %s%% utilization through the meters and nested allowances`, (utilization) => {
        const projected = headroom({
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: WEEK, utilization },
                { group: PLAN, periodSeconds: 5 * HOUR, utilization: 20 },
            ]),
        });
        expect(projected.percent).toBe(utilization);
        expect(projected.tone).toBe(`text-warning`);
        expect(meterFill(projected.percent)).toBe(2);
        expect(meterTrack(projected.percent)).toBe(`bg-content/10`);
        expect(walkPools(projected.pools, (pool) => pool).map(({ item, capped }) => [item.id, capped])).toEqual([
            [`plan:7d`, false],
            [`plan:5h`, false],
        ]);
    });
});

// The owner, 2026-12-24: the card listed `tab_flash_lite_preview, ic-2ba83c5286/…`, models nobody had asked about.
describe(`a model no limit covers`, () => {
    const reading: AccountUsage = {
        groups: allowanceGroups([{ group: GEMINI_GROUP, periodSeconds: WEEK, utilization: 58 }]),
        measuredAt: Date.now(),
        uncovered: [`tab_flash_lite_preview`],
    };

    it(`is said, by name and with no figure, only where it is the one asked about`, () => {
        const asked = planHeadroom(reading, { id: `claude-opus-4-6` })!;
        expect(asked.unmetered).toBe(`Claude Opus 4.6`);
        expect(headroomFigure(asked)).toBe(`–`);
        const covered = planHeadroom(reading, { id: `gemini-3.1-pro` })!;
        expect(covered.unmetered).toBeUndefined();
        expect(headroomFigure(covered)).toBe(`42%`);
        expect(usageDetail(covered)).not.toContain(`tab_flash`);
        expect(planHeadroom(reading)!.unmetered).toBeUndefined();
    });
});

describe(`a reset as a column says it`, () => {
    it(`is a wait inside the coming day, a day and time past it, and nothing once it is behind`, () => {
        const now = new Date(2026, 11, 24, 12, 0).getTime();
        const at = (hours: number): number => now / 1000 + hours * HOUR;
        expect(formatResetSoonOrAt(at(0.5), now)).toBe(`in 30m`);
        expect(formatResetSoonOrAt(at(1.5), now)).toBe(`in 1h 30m`);
        expect(formatResetSoonOrAt(at(72), now)).toBe(formatReset(at(72), now));
        expect(formatResetSoonOrAt(at(-1), now)).toBeUndefined();
    });
});

describe(`modelAllowance`, () => {
    // Named per-model pools, scoped and labeled the way Claude's own reader tags a tier.
    const scoped = (...names: readonly string[]): AccountUsage =>
        usage({
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: 5 * HOUR, utilization: 1 },
                ...names.map((name, index) => ({
                    group: PLAN,
                    periodSeconds: WEEK,
                    label: name,
                    utilization: index + 2,
                    gates: { models: [name] },
                })),
            ]),
        });

    it(`matches the plan's name for a model against the vendor's id and label alike`, () => {
        const opus = scoped(`Opus`, `Sonnet`);
        expect(modelAllowance(opus, { id: `claude-opus-4-6`, label: `Claude Opus 4.6` })?.name).toBe(`Opus`);
        expect(modelAllowance(opus, { id: `claude-sonnet-4-6`, label: `Claude Sonnet 4.6` })?.name).toBe(`Sonnet`);
    });

    it(`carries the pool's own figures, so the sentence and the meter can't disagree`, () => {
        const reading = usage({
            groups: allowanceGroups([{ group: PLAN, periodSeconds: WEEK, label: `Fable`, utilization: 94.4, resetsAt: 1_700_000, gates: { models: [`Fable`] } }]),
        });
        expect(modelAllowance(reading, { id: `claude-fable-5`, label: `Claude Fable 5` })).toEqual({
            name: `Fable`,
            percent: 94.4,
            resetsAt: 1_700_000,
        });
    });

    it(`says nothing for a plan that doesn't meter this model on its own`, () => {
        expect(
            modelAllowance(
                usage({
                    groups: allowanceGroups([
                        { group: PLAN, periodSeconds: 5 * HOUR, utilization: 10 },
                        { group: PLAN, periodSeconds: WEEK, utilization: 20 },
                    ]),
                }),
                { id: `claude-opus-4-6` },
            ),
        ).toBeUndefined();
        expect(modelAllowance(scoped(`Opus`), { id: `grok-4-fast`, label: `Grok 4 Fast` })).toBeUndefined();
        expect(modelAllowance(undefined, { id: `claude-opus-4-6`, label: `Claude Opus 4.6` })).toBeUndefined();
    });

    it(`names a Google family pool for the model it gates, in the provider's own words`, () => {
        const google = usage({
            groups: allowanceGroups([
                {
                    group: THIRD_PARTY,
                    periodSeconds: WEEK,
                    label: `Claude and GPT models · Weekly Limit`,
                    utilization: 73,
                },
            ]),
        });
        expect(modelAllowance(google, { id: `claude-opus-4-6-thinking` })?.name).toBe(`Claude and GPT models · Weekly Limit`);
        expect(modelAllowance(google, { id: `gemini-3-pro` })).toBeUndefined();
    });

    it(`prefers the more specific pool, and answers nothing when two are equally specific`, () => {
        // scoped('Opus', 'Claude Opus') has a specific match; scoped('Opus', 'Claude') ties, so neither wins.
        expect(modelAllowance(scoped(`Opus`, `Claude Opus`), { id: `claude-opus-4-6`, label: `Claude Opus 4.6` })?.name).toBe(`Claude Opus`);
        expect(modelAllowance(scoped(`Opus`, `Claude`), { id: `claude-opus-4-6`, label: `Claude Opus 4.6` })).toBeUndefined();
    });
});

// The ring's danger tone sits on the contract's one spent line, the same one the reading's own half of the verdict uses.
describe(`the ring's tone and the reading's verdict`, () => {
    it(`reads no reading as unknown, never exhausted`, () => {
        expect(readingHeadroom(undefined).kind).toBe(`unknown`);
    });

    it(`agree at the boundary`, () => {
        const at = planUsage([window({ utilization: 100 })]);
        const below = planUsage([window({ utilization: 99 })]);
        expect([readingHeadroom(at).kind, planHeadroom(at)?.tone]).toEqual([`spent`, `text-danger`]);
        expect([readingHeadroom(below).kind, planHeadroom(below)?.tone]).toEqual([`ready`, `text-warning`]);
    });
});

// Which reading an account row draws: the shared map (usageByAccount) when it has an entry, else the row's
// own attached reading.
describe(`liveUsage`, () => {
    afterEach(() => {
        usageByAccount.value = {};
    });

    it(`keeps a row's own reading when the map holds nothing for that account`, () => {
        const attached = usage({ measuredAt: T + 500 });
        expect(liveUsage(`gemini`, `gemini-account`, attached)).toBe(attached);
    });

    it(`reads the map wherever it has an entry, whichever source wrote it`, () => {
        const streamed = usage({ measuredAt: T + 900 });
        usageByAccount.value = { "claude:claude-1": streamed };
        // toEqual, not toBe: the shared store is a Vue ref, so what comes back is its reactive proxy.
        expect(liveUsage(`claude`, `claude-1`, usage({ measuredAt: T + 500 }))).toEqual(streamed);
        expect(liveUsage(`claude`, `claude-1`)).toEqual(streamed);
    });

    it(`finds a routed subscription under its provider-qualified key`, () => {
        const pulled = usage({ measuredAt: T + 100 });
        usageByAccount.value = { "gemini:g-1": pulled };
        expect(liveUsage(`gemini`, `g-1`)).toEqual(pulled);
        expect(liveUsage(`kimi`, `g-1`)).toBeUndefined();
    });
});

// A refusal outweighs the reading it contradicts: the pool that refused is the one whose polled reading also
// freezes, short of 100%.
describe(`liveUsage under a standing refusal`, () => {
    const refusedFor = (over: Partial<ProviderRefusal> = {}): ProviderRefusal => ({
        at: T + 1_000,
        kind: `limit`,
        message: `weekly limit reached`,
        account: `claude-1`,
        ...over,
    });
    const spent = (over: Partial<ProviderRefusal> = {}): Record<string, readonly ProviderRefusal[]> => ({ claude: [refusedFor(over)] });
    // Two pools, so what is pinned can be told apart from what is left alone.
    const pools = (over: Partial<AccountUsage> = {}): AccountUsage =>
        usage({
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: 5 * HOUR, utilization: 40 },
                { group: PLAN, periodSeconds: WEEK, utilization: 99.2 },
            ]),
            ...over,
        });
    const percentsOf = (reading: AccountUsage | undefined): (number | undefined)[] => windowsOf(reading).map((entry) => entry.utilization);

    // Resets both connection stores; a leaked row from another test would count as another account.
    const noRouted: TranslatorAccounts = { codex: [], grok: [], kimi: [], gemini: [] };
    afterEach(() => {
        providerRefusals.value = {};
        providerAccounts.value = { ...providerAccounts.value, claude: [] };
        translatorAccounts.value = noRouted;
    });

    it(`reads the pool that refused as full, not as the floor the last reading left behind`, () => {
        providerRefusals.value = spent();
        // The reading (measuredAt T + 500) predates the refusal (at T + 1000), the ordinary case.
        expect(percentsOf(liveUsage(`claude`, `claude-1`, pools({ measuredAt: T + 500 })))).toEqual([100, 40]);
        const projected = planHeadroom(liveUsage(`claude`, `claude-1`, pools({ measuredAt: T + 500 })));
        expect(formatRemaining(projected?.percent ?? 0, true)).toBe(`0% left`);
    });

    it(`pins only the pool that was binding, the others keep their own readings`, () => {
        providerRefusals.value = spent();
        const pinned = liveUsage(`claude`, `claude-1`, pools({ measuredAt: T + 500 }));
        expect(windowById(pinned, `plan:5h`)?.utilization).toBe(40);
        expect(pinned?.measuredAt).toBe(T + 500);
    });

    it(`says nothing about a sibling the refusal did not name, nor about another provider at all`, () => {
        providerRefusals.value = spent();
        const other = pools({ measuredAt: T + 500 });
        expect(liveUsage(`claude`, `claude-2`, other)).toBe(other);
        // Keyed by provider: Claude's refusal can't reach `claude-1` filed under a different provider (kimi).
        expect(liveUsage(`kimi`, `claude-1`, other)).toBe(other);
    });

    it(`is the spent-allowance refusal alone: a credential or a seat says nothing about a pool`, () => {
        const reading = pools({ measuredAt: T + 500 });
        providerRefusals.value = spent({ kind: `auth`, message: `401` });
        expect(liveUsage(`claude`, `claude-1`, reading)).toBe(reading);
        providerRefusals.value = spent({ kind: `entitlement`, message: `disabled for this seat` });
        expect(liveUsage(`claude`, `claude-1`, reading)).toBe(reading);
    });

    it(`lets go the moment a reading taken since finds room, the rule that settles the note beside it`, () => {
        providerRefusals.value = spent();
        const reopened = planUsage([window({ utilization: 12 })], { measuredAt: T + 2_000 });
        expect(liveUsage(`claude`, `claude-1`, reopened)).toBe(reopened);
        // Measured since and still spent is the refusal being confirmed, not answered.
        const stillSpent = usage({
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: 5 * HOUR, utilization: 40 },
                { group: PLAN, periodSeconds: WEEK, utilization: 100 },
            ]),
            measuredAt: T + 2_000,
        });
        expect(percentsOf(liveUsage(`claude`, `claude-1`, stillSpent))).toEqual([100, 40]);
        // Short of the contract's one spent line is room, the same verdict the daemon's pickers reach.
        expect(percentsOf(liveUsage(`claude`, `claude-1`, pools({ measuredAt: T + 2_000 })))).toEqual([99.2, 40]);
    });

    // Routed refusal names nobody; it speaks for every connection the provider holds.
    const kimiPools = (over: Partial<AccountUsage> = {}): AccountUsage =>
        usage({
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: 5 * HOUR, utilization: 93 },
                { group: PLAN, periodSeconds: WEEK, utilization: 79 },
            ]),
            ...over,
        });
    const kimiSpent = { kimi: [{ at: T + 2_000, kind: `limit` as const, message: `403 You've reached your 5-hour usage limit` }] };

    it(`reads a routed subscription as spent on the refusal that could name nobody`, () => {
        const reading = kimiPools({ measuredAt: T + 1_500 });
        translatorAccounts.value = { ...noRouted, kimi: [{ name: `kimi-1`, label: `Kimi Code session`, usage: reading }] };
        providerRefusals.value = kimiSpent;
        expect(percentsOf(liveUsage(`kimi`, `kimi-1`, reading))).toEqual([79, 100]);
    });

    // Each connection is answered by its own reading alone (refusal-verdict.ts, verdictOn): one account reading room
    // answered a nameless refusal for all of them, so a refused model read 0% while every turn on it was refused (2026-11-08).
    it(`is answered on each connection by its own reading since, never by another connection's room`, () => {
        const reading = kimiPools({ measuredAt: T + 1_500 });
        const spare = planUsage([window({ utilization: 20 })], { measuredAt: T + 3_000 });
        translatorAccounts.value = {
            ...noRouted,
            kimi: [
                { name: `kimi-1`, label: `Kimi Code session`, usage: reading },
                { name: `kimi-2`, label: `Kimi spare`, usage: spare },
            ],
        };
        providerRefusals.value = kimiSpent;
        expect(percentsOf(liveUsage(`kimi`, `kimi-1`, reading))).toEqual([79, 100]);
        // toEqual, not toBe: the rows seeded the shared map, and what comes back is its reactive proxy.
        expect(liveUsage(`kimi`, `kimi-2`, spare)).toEqual(spare);
    });

    // Judged on raw readings, not the pinned ones; a pin can't keep confirming its own refusal forever.
    it(`cannot keep itself standing: the note is judged on the raw reading, never on the pin it causes`, () => {
        const refusal = refusedFor();
        providerRefusals.value = spent();
        providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `claude-1`, label: `c`, connectedAt: 0, usage: pools({ measuredAt: T + 2_000 }) }] };
        // The raw 99.2% taken since answers it, so nothing is pinned and the note agrees.
        expect(percentsOf(liveUsage(`claude`, `claude-1`, pools({ measuredAt: T + 2_000 })))).toEqual([99.2, 40]);
        expect(refusalFor(`claude`, T + 5_000)?.current).toBe(false);
        const verdict = (percent: number): boolean | undefined =>
            refusalNote(refusal, [facts({ account: `claude-1`, measuredAt: T + 2_000, percent })], T + 5_000)?.current;
        expect(verdict(100)).toBe(true);
        usageByAccount.value = {};
    });

    it(`scopes provider refusals to the asked model so a Google third-party Opus limit does not annotate Gemini models`, () => {
        const opusReset = Math.floor(T / 1000) + 18_000;
        const googleReading = usage({
            groups: allowanceGroups([
                { group: GEMINI_GROUP, periodSeconds: WEEK, utilization: 0 },
                { group: THIRD_PARTY, periodSeconds: WEEK, utilization: 0 },
            ]),
            measuredAt: T - 1_000,
        });
        translatorAccounts.value = { ...noRouted, gemini: [{ name: `g-1`, label: `radarsu@gmail.com`, usage: googleReading }] };
        providerRefusals.value = {
            gemini: [{ at: T, kind: `limit`, account: `g-1`, model: `claude-opus-5-5-high`, resetsAt: opusReset, message: `5-hour third-party usage limit reached.` }],
        };
        expect(refusalFor(`gemini`, T + 5_000, { id: `gemini-4-neon` })).toBeUndefined();
        expect(refusalFor(`gemini`, T + 5_000, { id: `claude-opus-5-5-high` })?.current).toBe(true);
        expect(refusalFor(`gemini`, T + 5_000, { id: `claude-sonnet-5-5-high` })?.current).toBe(true);
        // Without a model, the provider's newest refusal still surfaces as before.
        expect(refusalFor(`gemini`, T + 5_000)?.current).toBe(true);
    });
});

// Same merge as liveUsage, for callers holding only an account id: the composer chip, picker rows, a
// refused-turn sentence.
describe(`usageStatusFor`, () => {
    afterEach(() => {
        usageByAccount.value = {};
    });

    it(`finds the daemon's reading on whichever list the account is on`, () => {
        providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `claude-1`, label: `Claude`, connectedAt: 0, usage: usage({ measuredAt: T }) }] };
        translatorAccounts.value = { ...translatorAccounts.value, gemini: [{ name: `g-1`, label: `Google`, usage: usage({ measuredAt: T + 7 }) }] };

        expect(usageStatusFor(`claude`, `claude-1`)?.measuredAt).toBe(T);
        // A routed subscription is keyed by its auth-file name, the key its row is drawn under.
        expect(usageStatusFor(`gemini`, `g-1`)?.measuredAt).toBe(T + 7);
        expect(usageStatusFor(`claude`, `nobody`)).toBeUndefined();
        expect(usageStatusFor(`claude`, undefined)).toBeUndefined();
        // Scoped to the asked provider; the same account name under a different provider wouldn't collide.
        expect(usageStatusFor(`kimi`, `claude-1`)).toBeUndefined();
    });

    it(`reads a turn's own frame once it has been written, the map being seeded from the rows and then kept newest`, () => {
        providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `claude-1`, label: `Claude`, connectedAt: 0, usage: usage({ measuredAt: T }) }] };
        usageByAccount.value = { ...usageByAccount.value, "claude:claude-1": usage({ measuredAt: T + 900 }) };
        expect(usageStatusFor(`claude`, `claude-1`)?.measuredAt).toBe(T + 900);
        usageByAccount.value = {};
    });
});

// The Usage tab's meters. Guards coverage: both native and routed accounts must appear, including a reading
// attached directly to the row rather than only the streamed map.
describe(`planLimitRows`, () => {
    const account = (over: Partial<OauthAccount> = {}): OauthAccount => ({ id: `claude-1`, label: `Claude`, connectedAt: 0, ...over });
    const noRouted: TranslatorAccounts = { codex: [], grok: [], kimi: [], gemini: [] };

    it(`draws a routed subscription's pulled reading, not just the native accounts`, () => {
        const rows = planLimitRows(
            {},
            { ...noRouted, gemini: [{ name: `antigravity-1`, label: `someone@gmail.com`, usage: usage({ measuredAt: T + 500 }) }] },
        );
        expect(rows.map((row) => [row.provider, row.label, row.percent])).toEqual([[`gemini`, `someone@gmail.com`, 42.4]]);
    });

    it(`lists an account with no reading and says which kind of nothing it is`, () => {
        // Kimi and SuperGrok are read like ChatGPT/Google (readable: true), so their row waits on a reading; Cursor's
        // plan publishes no limits at all (readable: false).
        const rows = planLimitRows(
            { claude: [account({ usage: usage({ measuredAt: T }) })], cursor: [account({ id: `cursor-1`, label: `Cursor` })] },
            { ...noRouted, grok: [{ name: `xai-1`, label: `SuperGrok` }], kimi: [{ name: `kimi-1`, label: `Kimi Code` }] },
        );
        expect(rows.map((row) => [row.label, row.percent, row.readable, row.pools.length])).toEqual([
            [`Claude`, 42.4, true, 1],
            [`Cursor`, undefined, false, 0],
            [`Kimi Code`, undefined, true, 0],
            [`SuperGrok`, undefined, true, 0],
        ]);
    });

    it(`sinks an unmeasured account below every measured one: unknown is not headroom`, () => {
        const rows = planLimitRows(
            {
                claude: [
                    account({ id: `unmeasured`, label: `Never ran` }),
                    account({ id: `busy`, label: `Nearly spent`, usage: planUsage([window({ utilization: 98 })], { measuredAt: T }) }),
                    account({ id: `idle`, label: `Plenty left`, usage: planUsage([window({ utilization: 4 })], { measuredAt: T }) }),
                ],
            },
            noRouted,
        );
        expect(rows.map((row) => row.label)).toEqual([`Nearly spent`, `Plenty left`, `Never ran`]);
    });

    it(`keys rows by provider and account, so two providers' auth files can't collide`, () => {
        const rows = planLimitRows(
            {},
            { ...noRouted, codex: [{ name: `default`, label: `ChatGPT` }], kimi: [{ name: `default`, label: `Kimi Code` }] },
        );
        expect(rows.map((row) => row.id)).toEqual([`codex:default`, `kimi:default`]);
    });

    it(`draws the map's reading over the account row it arrived with`, () => {
        usageByAccount.value = { "claude:claude-1": planUsage([window({ utilization: 96 })], { measuredAt: T + 900 }) };
        const rows = planLimitRows({ claude: [account({ usage: usage({ measuredAt: T + 500 }) })] }, noRouted);
        expect(rows[0]?.percent).toBe(96);
        usageByAccount.value = {};
    });

    it(`carries the translator's own bench of a routed credential onto its row, as a verdict waiting lifts`, () => {
        const rows = planLimitRows(
            {},
            {
                ...noRouted,
                kimi: [
                    { name: `kimi-1`, label: `Kimi Code`, cooling: { until: 4_000_000_000, reason: `quota exceeded` } },
                ],
            },
        );
        expect(rows[0]?.state).toEqual({ kind: `blocked`, fix: `wait`, reason: `quota exceeded`, until: 4_000_000_000 });
    });

    // 2026-11-21: each row judged its whole provider twice, so a list of N accounts judged it 2N times. The rows now read
    // one judgement of the provider (capacity/providerJudgement.ts), which must give every row what judging it alone did.
    it(`gives every stored account the verdict and reading it would get judged alone`, () => {
        const reading = (utilization: number, measuredAt: number): AccountUsage =>
            planUsage([window({ utilization, resetsAt: 9_000 })], { measuredAt });
        providerAccounts.value = {
            ...providerAccounts.value,
            claude: [
                account({ id: `full`, label: `Full`, usage: reading(100, 900) }),
                account({ id: `roomy`, label: `Roomy`, usage: reading(30, 900) }),
                account({ id: `answered`, label: `Answered`, usage: reading(20, 1_500) }),
                account({ id: `revoked`, label: `Revoked`, usage: reading(10, 900), needsReauth: true }),
            ],
        };
        usageByAccount.value = { "claude:roomy": reading(55, 1_200) };
        providerRefusals.value = {
            claude: [
                { at: 1_000, kind: `limit`, message: `weekly limit`, account: `full` },
                { at: 1_100, kind: `limit`, message: `limit`, resetsAt: 8_000 },
            ],
        };
        const rows = planLimitRows(providerAccounts.value, noRouted, 1_000_000);
        const stored = providerAccounts.value[`claude`] ?? [];
        const drawn = stored.map((own) => rows.find((entry) => entry.account === own.id));
        const alone = stored.map((own) => {
            const judged = liveUsage(`claude`, own.id, own.usage, undefined, 1_000_000);
            const state = accountState(`claude`, accountFacts(own), undefined, 1_000_000);
            return { state, percent: usagePercent(judged), measuredAt: judged?.measuredAt };
        });
        expect(drawn.map((entry) => ({ state: entry?.state, percent: entry?.percent, measuredAt: entry?.measuredAt }))).toEqual(alone);
        expect(new Set(rows.map((entry) => entry.state.kind))).toEqual(new Set([`spent`, `ready`, `blocked`]));
        usageByAccount.value = {};
        providerRefusals.value = {};
        providerAccounts.value = { ...providerAccounts.value, claude: [] };
    });

    // 2026-12-18: two Devin refusals from two days back dated Usage left "1d ago" through every press. Devin publishes no
    // limits, so the only "reading" was the one the refusals made, stamped with when they were filed.
    it(`dates a row by its last reading, never by the refusal laid on an account with none`, () => {
        providerRefusals.value = { claude: [{ at: T, kind: `limit`, message: `limit reached`, account: `claude-1`, model: `claude-opus-5-5` }] };
        const [row] = planLimitRows({ claude: [account()] }, noRouted, T + 60_000);
        expect(row?.pools.map((pool) => pool.percent)).toEqual([100]);
        expect(row?.measuredAt).toBeUndefined();
        const [read] = planLimitRows({ claude: [account({ usage: usage({ measuredAt: T + 500 }) })] }, noRouted, T + 60_000);
        expect(read?.measuredAt).toBe(T + 500);
        providerRefusals.value = {};
    });

    it(`judges each row by the contract's rule on the facts it carries, as the daemon does`, () => {
        const seat = `Your organization has disabled Claude Code`;
        const [seatless] = planLimitRows({ claude: [account({ usage: usage(), seatRefusal: seat })] }, noRouted);
        expect(seatless?.state).toEqual({ kind: `blocked`, fix: `admin`, reason: seat });
        const [revoked] = planLimitRows({ claude: [account({ usage: usage(), seatRefusal: seat, needsReauth: true })] }, noRouted);
        expect(revoked?.state).toEqual({ kind: `blocked`, fix: `reconnect`, reason: `sign-in expired` });
    });

    it(`draws an older daemon's flat windows reading after wire conversion`, () => {
        const legacy = {
            measuredAt: T,
            windows: [
                { kind: `seven_day`, utilization: 50, gates: `all` as const },
                { kind: `five_hour`, utilization: 20, gates: `all` as const },
            ],
        };
        const decoded = AccountUsageWireSchema.parse(legacy);
        expect(decoded).toEqual(legacyUsage(legacy));
        const [row] = planLimitRows({ claude: [account({ usage: decoded })] }, noRouted);
        expect(row?.pools.map((pool) => [pool.id, pool.within, pool.depth])).toEqual([
            [`plan:7d`, undefined, 0],
            [`plan:5h`, `plan:7d`, 1],
        ]);
    });
});

// The one verdict every headroom surface reads: the contract's rule (serviceStates) over the very facts the daemon judges
// by, the account rows, their freshest readings and every refusal on file, so this window and the daemon cannot disagree.
describe(`accountState`, () => {
    afterEach(() => {
        usageByAccount.value = {};
        providerRefusals.value = {};
        providerAccounts.value = { ...providerAccounts.value, claude: [] };
    });
    const row = (over: Partial<ServiceFacts> = {}): ServiceFacts => ({ account: `claude-1`, ...over });

    it(`judges the plan-limit half on a reading that landed after the list`, () => {
        const reopensAt = Math.floor(T / 1000) + 9_000;
        usageByAccount.value = { "claude:claude-1": planUsage([window({ utilization: 100, resetsAt: reopensAt })], { measuredAt: T + 900 }) };
        expect(accountState(`claude`, row({ usage: usage({ measuredAt: T + 500 }) }))).toEqual({ kind: `spent`, reopensAt });
        expect(accountState(`claude`, row())).toEqual({ kind: `spent`, reopensAt });
    });

    it(`reads an account nothing has measured as unknown, never as room`, () => {
        expect(accountState(`claude`, row())).toEqual({ kind: `unknown` });
    });

    // 2026-10-10/10-11 (stark-gale, mellow-gale): an account refused at a rounded 100 was spent to the daemon and "ready,
    // 0 room" here, because this window held only the provider's last refusal and another account's had replaced it.
    it(`holds an account spent at a rounded 100 by its own refusal on file, whatever another account was refused since`, () => {
        const atLine = planUsage([window({ utilization: 100, rounded: true, resetsAt: 9_000 })], { measuredAt: 900 });
        providerAccounts.value = {
            ...providerAccounts.value,
            claude: [
                { id: `claude-1`, label: `radarsu`, connectedAt: 0, usage: atLine },
                { id: `claude-2`, label: `other`, connectedAt: 0, usage: usage({ measuredAt: 900 }) },
            ],
        };
        const own: ProviderRefusal = { at: 1_000, kind: `limit`, message: `weekly limit`, account: `claude-1` };
        const elsewhere: ProviderRefusal = { at: 2_000, kind: `auth`, message: `token revoked`, account: `claude-2` };
        providerRefusals.value = { claude: [own, elsewhere] };
        expect(accountState(`claude`, row({ usage: atLine }), undefined, 1_000_000)).toEqual({ kind: `spent`, reopensAt: 9_000 });
        expect(accountState(`claude`, row({ usage: atLine }), { id: `claude-opus-4-6` }, 1_000_000)).toEqual({ kind: `spent`, reopensAt: 9_000 });
        // The window's answer is the daemon's rule over the same facts, not a copy of a verdict it was sent.
        const daemon = serviceStates(
            [
                { account: `claude-1`, usage: atLine, label: `radarsu` },
                { account: `claude-2`, usage: usage({ measuredAt: 900 }), label: `other` },
            ],
            [own, elsewhere],
            undefined,
            1_000_000,
        );
        expect(accountState(`claude`, row({ usage: atLine }), undefined, 1_000_000)).toEqual(daemon.get(`claude-1`) ?? { kind: `unknown` });
        // A reading with room taken since answers it, here as there.
        usageByAccount.value = { "claude:claude-1": planUsage([window({ utilization: 40, rounded: true })], { measuredAt: 1_500 }) };
        expect(accountState(`claude`, row({ usage: atLine }), undefined, 1_000_000)).toEqual({ kind: `ready`, room: 60 });
    });

    it(`lets a bench lift at its own instant`, () => {
        const benched = row({ cooling: { until: 1_000, reason: `cooling down` }, usage: usage({ measuredAt: 500 }) });
        expect(accountState(`claude`, benched, undefined, 999_000)).toEqual({ kind: `blocked`, fix: `wait`, reason: `cooling down`, until: 1_000 });
        expect(accountState(`claude`, benched, undefined, 1_000_000)).toEqual({ kind: `ready`, room: 57.6 });
    });

    // 2026-10-20: the daemon held Codex spent until the provider's "try again at 1:53 PM"; this window re-judged the pinned
    // 5-hour pool by that pool's own reset and drew "spent · 19:55" beside a picker saying "Back at 15:53".
    it(`reopens a refused account when the provider said to try again, and draws the pin so`, () => {
        const until = Math.ceil(Date.now() / 1000) + 3_600;
        const reading = usage({
            // The five-hour window the refusal was refused in, read since at room it does not have: the provider's
            // instant names that window's reset (a minute apart), so it outranks the reading for every model.
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: WEEK, utilization: 0, resetsAt: until + 86_400 },
                { group: PLAN, periodSeconds: 5 * HOUR, utilization: 0, resetsAt: until + 60 },
            ]),
            measuredAt: 2_000,
        });
        translatorAccounts.value = { codex: [{ name: `team.json`, label: `team`, usage: reading }], grok: [], kimi: [], gemini: [] };
        providerRefusals.value = { codex: [{ at: 1_000, kind: `limit`, message: `try again at 1:53 PM`, model: `gpt-6.1-sol`, resetsAt: until }] };
        const refused = row({ account: `team.json`, usage: reading });
        expect(accountState(`codex`, refused)).toEqual({ kind: `spent`, reopensAt: until });
        expect(accountState(`codex`, refused, { id: `gpt-6-luna` })).toEqual({ kind: `spent`, reopensAt: until });
        expect(windowsOf(liveUsage(`codex`, `team.json`, reading)).map((entry) => [entry.utilization, entry.resetsAt])).toEqual([
            [0, until + 86_400],
            [100, until],
        ]);
        // The picker's row and the subagent listing read the same fleet answer for the model.
        expect(modelCapacity(`codex`, { id: `gpt-6.1-sol` })).toEqual({ kind: `spent`, accounts: 1, reopensAt: until, pool: undefined });
        translatorAccounts.value = { codex: [], grok: [], kimi: [], gemini: [] };
    });

    it(`answers for the model asked about, not the account's tightest pool`, () => {
        const opusSpent = usage({
            groups: allowanceGroups([
                { group: PLAN, periodSeconds: WEEK, utilization: 30 },
                { group: PLAN, periodSeconds: WEEK, label: `Opus`, utilization: 100, gates: { models: [`Opus`] } },
            ]),
            measuredAt: T + 500,
        });
        const judged = row({ usage: opusSpent });
        expect(accountState(`claude`, judged)).toEqual({ kind: `ready`, room: 70 });
        expect(accountState(`claude`, judged, { id: `claude-opus-4-6` })).toEqual({ kind: `spent`, pool: `Opus` });
    });
});

// The aggregate a row list can't answer past dozens of accounts: how much of the fleet can run, where, and
// what's broken.
describe(`plan-limit aggregates`, () => {
    const poolOf = (over: Partial<PlanLimitPool> = {}): PlanLimitPool => ({
        id: `plan:7d`,
        group: `plan`,
        depth: 0,
        capped: false,
        periodSeconds: WEEK,
        label: `Weekly`,
        percent: 0,
        resetsAt: 5_000,
        gates: `all`,
        ...over,
    });
    // A row as planLimitRows would build it, its verdict judged by the contract's rule from `facts` (now = 0).
    const at = (percent: number | undefined, over: Partial<PlanLimitRow> & { readonly marks?: Partial<ServiceFacts> } = {}): PlanLimitRow => {
        const { marks, ...rest } = over;
        const account = `${percent ?? `none`}`;
        const judged: ServiceFacts = {
            account,
            usage: percent === undefined ? undefined : planUsage([window({ label: `Weekly`, utilization: percent, resetsAt: 5_000 })]),
            ...marks,
        };
        return {
            id: `claude:${account}`,
            provider: `claude`,
            account,
            label: `account`,
            identity: undefined,
            unread: undefined,
            percent,
            pools: percent === undefined ? [] : [poolOf({ percent })],
            binding: percent === undefined ? undefined : poolOf({ percent }),
            measuredAt: percent === undefined ? undefined : 0,
            stale: false,
            readable: true,
            routed: false,
            state: serviceState(judged, [], undefined, 0),
            facts: judged,
            ...rest,
        };
    };

    it(`bands on the contract's one spent line and the tight tint, and keeps the two kinds of "no reading" apart`, () => {
        expect(at(89).percent).toBe(89);
        expect([planLimitBand(at(100)), planLimitBand(at(99)), planLimitBand(at(75)), planLimitBand(at(74))]).toEqual([
            `spent`,
            `tight`,
            `tight`,
            `room`,
        ]);
        expect(planLimitBand(at(undefined))).toBe(`unread`);
        expect(planLimitBand(at(undefined, { readable: false }))).toBe(`none`);
    });

    it(`groups by provider, most-constrained provider first, with an unread provider last`, () => {
        const groups = planLimitGroups([
            at(20, { id: `a`, provider: `gemini` }),
            at(undefined, { id: `b`, provider: `kimi`, readable: false }),
            at(95, { id: `c`, provider: `claude` }),
        ]);
        expect(groups.map((group) => group.provider)).toEqual([`claude`, `gemini`, `kimi`]);
        expect(groups[0]?.tightest?.id).toBe(`c`);
        expect(groups[2]?.counts.none).toBe(1);
    });

    it(`names the soonest pool still ahead of us, never one that has already reopened`, () => {
        const past = at(30, { id: `past`, pools: [poolOf({ id: `plan:5h`, periodSeconds: 5 * HOUR, label: `5-hour`, percent: 30, resetsAt: 1_000 })] });
        const future = at(40, { id: `future`, pools: [poolOf({ percent: 40, resetsAt: 9_000 })] });
        // now = 5s in epoch ms ⇒ the 1,000s reset is behind us and the 9,000s one is not.
        expect(planLimitSummary([past, future], 5_000_000).nextResetAt).toBe(9_000);
        expect(planLimitSummary([past], 5_000_000).nextResetAt).toBeUndefined();
    });

    // A stored refusal can outlive its own truth for a week; the record existing doesn't mean it's current.
    it(`hands each provider its own newest refusal, and points it at the account it names`, () => {
        const message = `You've reached your usage limit`;
        const refusals = { kimi: [{ at: 500, kind: `auth` as const, message: `older` }, { at: 1_000, kind: `limit` as const, message, account: `20` }] };
        const groups = planLimitGroups([at(20, { id: `k`, provider: `kimi` }), at(95, { id: `c` })], refusals, 5_000);
        expect(groups.find((group) => group.provider === `claude`)?.refusal).toBeUndefined();
        const kimiRefusal = groups.find((group) => group.provider === `kimi`)?.refusal;
        expect(kimiRefusal?.line).toContain(message);
        expect(kimiRefusal?.line).toContain(formatAge(1_000, 5_000));
        expect(kimiRefusal?.current).toBe(true);
        expect(groups[1]?.refusedRow?.id).toBe(`k`);
    });

    // Headroom answers a spent pool, a working credential answers a rejected one — and only from the same account.
    const reading = facts;

    it(`keeps a spent-pool refusal standing until a reading taken since finds headroom`, () => {
        const refusal = { at: 1_000, kind: `limit` as const, message: `spent` };
        const current = (readings: ServiceFacts[]): boolean | undefined => refusalNote(refusal, readings, 5_000)?.current;
        // Nothing measured at all, and a reading from before the refusal: neither can contradict it.
        expect(current([])).toBe(true);
        expect(current([reading({ measuredAt: 500 })])).toBe(true);
        // Measured since, and still spent: the refusal is exactly what that pool is saying.
        expect(current([reading({ percent: 100 })])).toBe(true);
        // Measured since, with room: the pool reopened and the refusal is history.
        expect(current([reading()])).toBe(false);
        expect(refusalNote(undefined, [], 5_000)).toBeUndefined();
    });

    it(`answers a rejected credential with the named account's own sign-in, not a sibling's percentage`, () => {
        const refusal = { at: 1_000, kind: `auth` as const, message: `401 OAuth access token has been revoked.`, account: `a` };
        const current = (readings: ServiceFacts[]): boolean | undefined => refusalNote(refusal, readings, 5_000)?.current;
        // Sibling account b reads fine; the named account a's own reading predates the refusal — neither answers it.
        expect(current([reading({ account: `b` }), reading({ measuredAt: 500 })])).toBe(true);
        // Named account a reads since: the credential itself worked, proving the token was re-minted.
        expect(current([reading({ account: `b` }), reading()])).toBe(false);
        // Read since, but the store has given up on the credential: a reconnect is the only thing that fixes it.
        expect(current([reading({ needsReauth: true })])).toBe(true);
        // Nothing read at all yet (mid-load): absence is not evidence, so the refusal keeps standing.
        expect(current([])).toBe(true);
    });

    // An `entitlement` refusal can't be answered by any reading: a blocked seat's token still authenticates and
    // its pools still publish normally. Only the daemon's own turn-succeeded clear settles it.
    it(`keeps a revoked seat standing under a reading that would answer any other refusal`, () => {
        const refusal = { at: 1_000, kind: `entitlement` as const, message: `organization has disabled`, account: `a` };
        const current = (readings: ServiceFacts[]): boolean | undefined => refusalNote(refusal, readings, 5_000)?.current;
        // Would answer an `auth` or `limit` refusal; says nothing about whether the seat may run at all.
        expect(current([reading({ measuredAt: 2_000, percent: 3, needsReauth: false })])).toBe(true);
        // Not even a reading taken long after it, which is the state a five-minute sweep guarantees.
        expect(current([reading({ measuredAt: 4_999 })])).toBe(true);
        const message = `organization has disabled`;
        const standing = refusalNote({ at: 1_000, kind: `entitlement` as const, message, account: `a` }, [reading()], 5_000);
        expect(standing?.line).toContain(message);
        expect(standing?.line).toContain(formatAge(1_000, 5_000));
        expect(standing?.current).toBe(true);
    });

    it(`settles a refusal whose account has been disconnected, instead of shouting about one nobody holds`, () => {
        const message = `401 OAuth access token has been revoked.`;
        const refusal = { at: 1_000, kind: `auth` as const, message, account: `a` };
        const note = refusalNote(refusal, [reading({ account: `b`, measuredAt: 500 })], 5_000);
        expect(note?.current).toBe(false);
        expect(note?.line).toContain(formatAge(1_000, 5_000));
        expect(note?.line).not.toContain(message);
    });

    // Condition comes from the refusal's own `kind`, not the frame code, so a spent Kimi plan doesn't read as a
    // broken sign-in. Quoted verbatim while current; the words move to `detail` once answered.
    it(`quotes the provider while the refusal stands, and says what answered it once one has`, () => {
        const message = `API Error: 403 You've reached your usage limit for this billing cycle.`;
        const standingLimit = refusalNote({ at: 0, kind: `limit`, message }, [], 300_000);
        expect(standingLimit?.line).toContain(message);
        expect(standingLimit?.line).toContain(formatAge(0, 300_000));
        expect(standingLimit?.current).toBe(true);

        const tokenMessage = `token revoked`;
        const standingAuth = refusalNote({ at: 0, kind: `auth`, message: tokenMessage }, [], 300_000);
        expect(standingAuth?.line).toContain(tokenMessage);
        expect(standingAuth?.current).toBe(true);
        expect(standingAuth?.line).not.toEqual(standingLimit?.line);

        const answered = refusalNote({ at: 0, kind: `auth`, message: tokenMessage }, [reading({ measuredAt: 1_000 })], 300_000);
        expect(answered?.current).toBe(false);
        expect(answered?.line).not.toContain(tokenMessage);
        expect(answered?.line).not.toEqual(standingAuth?.line);
        expect(answered?.detail).toBe(tokenMessage);

        const answeredLimit = refusalNote({ at: 0, kind: `limit`, message }, [reading({ measuredAt: 1_000 })], 300_000);
        expect(answeredLimit?.current).toBe(false);
        expect(answeredLimit?.line).not.toContain(message);
        expect(answeredLimit?.line).not.toEqual(standingLimit?.line);
    });

    // A spent pool isn't raised as an alarm: it refills on schedule and the translator already routes around it.
    // Only a credential that can't be refreshed is.
    it(`raises only a credential that cannot be refreshed, never a pool that will reopen on its own`, () => {
        const summary = planLimitSummary([
            at(100, { id: `spent` }),
            at(10, { id: `fine` }),
            at(undefined, { id: `broken`, marks: { needsReauth: true } }),
            at(undefined, { id: `unread` }),
        ]);
        expect(summary.attention).toEqual([{ fix: `reconnect`, rows: [expect.objectContaining({ id: `broken` })], reasons: [`sign-in expired`] }]);
        // Every account is still banded, so what the alarm dropped the capacity strip keeps; the dead one bands as
        // blocked rather than as one more account waiting on a reading.
        expect(summary.counts).toEqual({ blocked: 1, spent: 1, tight: 0, room: 1, unread: 1, none: 0 });
        expect(summary.accounts).toBe(4);
    });

    // Its pools still read after an organisation takes the seat away, so only the refusal can say it serves nothing.
    it(`raises an account that lost its seat, and names a dead sign-in on it first`, () => {
        const seatless = at(20, { id: `seatless`, marks: { seatRefusal: `Your organization has disabled Claude Code` } });
        const both = at(20, { id: `both`, marks: { needsReauth: true, seatRefusal: `Your organization has disabled Claude Code` } });
        expect(planLimitBand(seatless)).toBe(`blocked`);
        // Grouped by who can fix it, never by the words: the admin hands a seat back, a sign-in is renewed here.
        expect(planLimitSummary([seatless, both]).attention).toEqual([
            { fix: `reconnect`, rows: [expect.objectContaining({ id: `both` })], reasons: [`sign-in expired`] },
            { fix: `admin`, rows: [expect.objectContaining({ id: `seatless` })], reasons: [`Your organization has disabled Claude Code`] },
        ]);
    });

    // Even a spent account whose credential is dead belongs here: on the reauth, not on the spend.
    it(`raises a dead credential whatever its pools say`, () => {
        const summary = planLimitSummary([at(100, { id: `both`, marks: { needsReauth: true } }), at(100, { id: `justSpent` })]);
        expect(summary.attention.flatMap((group) => group.rows.map((row) => row.id))).toEqual([`both`]);
    });

    // The state that made a 33-account Google fleet read 100% with two untouched allowances sitting in it: a
    // credential the translator has taken out of rotation for good reads as neither spent nor unread.
    it(`raises a credential benched for good, and leaves one benched until an instant to reopen on its own`, () => {
        const benched = at(undefined, { id: `no-project`, routed: true, marks: { cooling: { reason: `no Antigravity project on this Google account` } } });
        const cooling = at(undefined, { id: `cooling`, routed: true, marks: { cooling: { until: 9_000, reason: `Individual quota reached` } } });
        const summary = planLimitSummary([benched, cooling]);
        expect(summary.attention).toEqual([
            { fix: `reconnect`, rows: [expect.objectContaining({ id: `no-project` })], reasons: [`no Antigravity project on this Google account`] },
        ]);
        // A bench with an instant is waited out like a spent pool, and counted as one.
        expect([planLimitBand(benched), planLimitBand(cooling)]).toEqual([`blocked`, `spent`]);
    });
});

describe(`walkPools`, () => {
    const pool = (id: string, percent: number, over: Partial<PlanLimitPool> = {}): PlanLimitPool => ({
        id,
        group: `plan`,
        depth: 0,
        capped: false,
        label: id,
        percent,
        resetsAt: undefined,
        gates: `all`,
        ...over,
    });
    const placements = (pools: readonly PlanLimitPool[]) =>
        walkPools(pools, (entry) => entry).map(({ item, depth, parent, capped }) => [item.id, depth, parent?.id, capped]);

    it(`hangs the 5-hour session under the week via within, whatever order they arrive in`, () => {
        expect(placements([pool(`plan:5h`, 50, { within: `plan:7d` }), pool(`plan:7d`, 29)])).toEqual([
            [`plan:7d`, 0, undefined, false],
            [`plan:5h`, 1, `plan:7d`, false],
        ]);
    });

    it(`nests multi-level windows by within`, () => {
        expect(
            placements([
                pool(`plan:1mo`, 5),
                pool(`plan:7d`, 20, { within: `plan:1mo` }),
                pool(`plan:7d:opus`, 10, { within: `plan:7d`, gates: { models: [`Opus`] } }),
                pool(`plan:5h`, 30, { within: `plan:7d` }),
            ]),
        ).toEqual([
            [`plan:1mo`, 0, undefined, false],
            [`plan:7d`, 1, `plan:1mo`, false],
            [`plan:7d:opus`, 2, `plan:7d`, false],
            [`plan:5h`, 2, `plan:7d`, false],
        ]);
    });

    it(`caps everything under a spent holder (ignoring rounded 100s), and nothing in another group`, () => {
        expect(
            placements([
                pool(`plan:7d`, 100),
                pool(`plan:5h`, 0, { within: `plan:7d` }),
                pool(`plan:7d:flash`, 100, { within: `plan:7d`, gates: { models: [`Flash`] } }),
                pool(`plan:24h:flash`, 10, { within: `plan:7d:flash`, gates: { models: [`Flash`] } }),
                pool(`gemini:7d`, 20, { group: `gemini`, gates: { models: [`gemini`] } }),
            ]),
        ).toEqual([
            [`plan:7d`, 0, undefined, false],
            [`plan:5h`, 1, `plan:7d`, true],
            [`plan:7d:flash`, 1, `plan:7d`, true],
            [`plan:24h:flash`, 2, `plan:7d:flash`, true],
            [`gemini:7d`, 0, undefined, false],
        ]);
        expect(placements([pool(`plan:7d`, 100, { rounded: true }), pool(`plan:5h`, 0, { within: `plan:7d` })])).toEqual([
            [`plan:7d`, 0, undefined, false],
            [`plan:5h`, 1, `plan:7d`, false],
        ]);
    });

    it(`leaves unplaced and unknown-length windows at the top`, () => {
        expect(
            placements([
                pool(`plan:7d`, 100),
                pool(`credits`, 40, { group: `credits` }),
                pool(`gemini`, 20, { group: `gemini`, gates: { models: [`gemini`] } }),
            ]),
        ).toEqual([
            [`plan:7d`, 0, undefined, false],
            [`credits`, 0, undefined, false],
            [`gemini`, 0, undefined, false],
        ]);
    });
});

describe(`poolGroups`, () => {
    it(`adds group headings for multi-family/multi-window groups without duplicating lone unknown-length windows`, () => {
        const projected = headroom({
            groups: allowanceGroups([
                { group: THIRD_PARTY, periodSeconds: WEEK, utilization: 29 },
                { group: THIRD_PARTY, periodSeconds: 5 * HOUR, utilization: 36 },
                { group: GEMINI_GROUP, utilization: 18 },
            ]),
        });
        const sections = poolGroups(projected.pools);
        expect(
            sections.map((section) => ({
                id: section.id,
                heading: section.heading,
                rows: section.entries.map((entry) => [entry.item.id, entry.label, entry.depth]),
            })),
        ).toEqual([
            {
                id: GOOGLE_GEMINI_GROUP,
                heading: undefined,
                rows: [[`gemini`, `Gemini models`, 0]],
            },
            {
                id: GOOGLE_THIRD_PARTY_GROUP,
                heading: `Claude and GPT models`,
                rows: [
                    [`3p:7d`, `Weekly`, 0],
                    [`3p:5h`, `5-hour session`, 1],
                ],
            },
        ]);
    });
});
