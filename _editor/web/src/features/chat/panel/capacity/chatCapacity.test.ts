import { setLocale } from "@intentic/ui/i18n";
import type { AccountUsage, TranslatorAccount, TranslatorAccounts } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import {
    allowanceGroups,
    GOOGLE_GEMINI_GROUP,
    GOOGLE_THIRD_PARTY_GROUP,
    type GroupSpec,
    legacyUsage,
    type MeterSpec,
    PLAN_GROUP,
} from "@intentic/sandbox-contract/models/allowances";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { type CapacityBlocked, type CapacityMine, chatCapacity, hasCapacity } from "./chatCapacity";
import { CAPACITY_RAIL_PX, PANE_COMFORT_PX, railFitsBeside } from "./railWidth";
import { providerAccounts, providerRefusals, translatorAccounts, usageByAccount } from "../../../../models/providers/providerAccounts";
import { accountFixLabel } from "../../../../models/providers/usage/usageStatus";

// The rail's offers all have published room, and everything it withholds is accounted for: spent, refused, dropped,
// pooled, or left unknown by an allowance the provider does not publish.

// The real clock, to the second: a row draws its reading as it stands at that clock (usageAt), whatever instant the rail
// is asked at, so a fixture set at a fixed date lapses once the calendar passes its resets.
const NOW = Math.floor(Date.now() / 1000) * 1000;
const MINUTE = 60_000;
const HOUR = 3_600;
const WEEK = 7 * 86_400;
const PLAN: GroupSpec = { id: PLAN_GROUP, gates: `all` };
const THIRD_PARTY: GroupSpec = { id: GOOGLE_THIRD_PARTY_GROUP, label: `Claude and GPT models`, gates: { models: [`claude`, `gpt`] } };
const GEMINI: GroupSpec = { id: GOOGLE_GEMINI_GROUP, label: `Gemini models`, gates: { models: [`gemini`] } };
// An instant `seconds` after NOW in epoch seconds, as a pool's reset or a bench's end is published.
const after = (seconds: number): number => NOW / 1000 + seconds;
const NO_ROUTED: TranslatorAccounts = { codex: [], grok: [], kimi: [], gemini: [] };
// The daemon's own bench sentence for a Google credential with no Antigravity project (translator.ts), carried
// verbatim on the wire as `cooling.reason` with no `until`, since no wait fixes it.
const NO_PROJECT = `no Antigravity project on this Google account`;

type Pool = Omit<MeterSpec, `group`> & { readonly group?: GroupSpec };
const pools = (...specs: readonly Pool[]): AccountUsage => ({
    measuredAt: NOW - MINUTE,
    groups: allowanceGroups(specs.map((spec) => ({ resetsAt: after(HOUR), ...spec, group: spec.group ?? PLAN }))),
});
const session = (utilization: number, over: Partial<Pool> = {}): Pool => ({ periodSeconds: 5 * HOUR, utilization, ...over });
const week = (utilization: number, over: Partial<Pool> = {}): Pool => ({ periodSeconds: WEEK, utilization, resetsAt: after(400_000), ...over });
const fable = (utilization: number): Pool => week(utilization, { label: `Fable`, gates: { models: [`Fable`] } });
const usage = (percent: number): AccountUsage => pools(week(percent, { resetsAt: after(HOUR) }));

/** Claude's accounts, each named by its id. */
const claudeAre = (accounts: Readonly<Record<string, Partial<OauthAccount>>>): void => {
    providerAccounts.value = { claude: Object.entries(accounts).map(([id, over]) => ({ id, label: id, connectedAt: 0, ...over })) };
};
/** The Google subscription's sign-ins, `g1` on. */
const googles = (...accounts: Partial<TranslatorAccount>[]): void => {
    translatorAccounts.value = { ...NO_ROUTED, gemini: accounts.map((over, at) => ({ name: `g${at + 1}`, label: `g${at + 1}@gmail.com`, ...over })) };
};
const rail = (mine?: CapacityMine) => chatCapacity([], NOW, mine);
const rows = (mine?: CapacityMine) => rail(mine).providers[0]?.rows ?? [];
const lanes = () => rows()[0]?.lanes ?? [];

afterEach(() => {
    providerAccounts.value = {};
    translatorAccounts.value = NO_ROUTED;
    providerRefusals.value = {};
    usageByAccount.value = {};
});

describe(`which accounts are offered`, () => {
    it(`lists the ones with room, roomiest first, and holds back the spent`, () => {
        claudeAre({ busy: { usage: usage(62) }, spent: { usage: usage(100) }, fresh: { usage: usage(8) }, unread: {} });
        const [entry] = rail().providers;
        expect(entry?.rows.map((row) => row.label)).toEqual([`fresh`, `busy`, `unread`]);
        // No reading is said as such, never drawn as room.
        expect(entry?.rows.at(-1)).toMatchObject({ percent: undefined, note: `no reading yet` });
        expect([entry?.ready, entry?.total, rail().out]).toEqual([3, 4, []]);
    });

    it(`offers an account to the last fraction of its pool, native or routed`, () => {
        claudeAre({ edge: { usage: usage(99.9999) } });
        googles({ usage: usage(99.9999) });
        expect(rail().providers.map((entry) => [entry.provider, entry.ready, entry.rows[0]?.percent])).toEqual([
            [`claude`, 1, 99.9999],
            [`gemini`, 1, 99.9999],
        ]);
    });

    it(`goes by the pools that gate every turn: a spent model's own keeps the account, a spent shared one drops it`, () => {
        claudeAre({ a: { usage: pools(session(58), week(73), fable(100)) } });
        expect(rows()[0]?.percent).toBe(73);
        claudeAre({ a: { usage: pools(session(100), fable(4)) } });
        expect([rail().providers, rail().out[0]]).toEqual([[], expect.objectContaining({ reason: `spent`, reopensAt: after(HOUR) })]);
    });

    it(`reads a plan with no pool for every model by its roomiest family`, () => {
        googles({ usage: pools(week(100, { group: GEMINI }), week(21, { group: THIRD_PARTY })) });
        expect(rows()[0]?.percent).toBe(21);
        googles({ usage: pools(week(100, { group: GEMINI }), week(100, { group: THIRD_PARTY })) });
        expect(rail().providers).toEqual([]);
    });

    // A model with no published pool leaves the service verdict unknown; that does not make spent bars useful.
    it(`is out once every published allowance is spent, dated by one that hands room back and never by a rounded 100`, () => {
        const families = (rounded: boolean): AccountUsage => ({
            ...pools(
                week(100, { group: THIRD_PARTY, rounded }),
                session(0, { group: THIRD_PARTY, resetsAt: after(1_000) }),
                week(100, { group: GEMINI, rounded, resetsAt: after(200_000) }),
            ),
            uncovered: [`gemini-unmeasured`],
        });
        googles({ usage: families(false) });
        expect([rail().providers, rail().out[0]]).toEqual([[], expect.objectContaining({ reason: `spent`, reopensAt: after(200_000) })]);
        googles({ usage: families(true) });
        expect([rail().providers.length, rail().out]).toEqual([1, []]);
    });

    it(`dates a return by the pool that is spent, and takes one past its reset as reset`, () => {
        claudeAre({ a: { usage: pools(session(20), week(100)) } });
        expect(rail().out).toEqual([
            { provider: `claude`, label: `Claude Code`, reason: `spent`, reopensAt: after(400_000), detail: undefined, mine: false },
        ]);
        claudeAre({ a: { usage: pools(week(100, { resetsAt: after(-60) })) } });
        expect(rail().out).toEqual([]);
    });

    it(`puts the roomiest provider first, and one that publishes no usage behind every one that does`, () => {
        claudeAre({ a: { usage: usage(70) } });
        googles({ usage: usage(12) });
        translatorAccounts.value = { ...translatorAccounts.value, grok: [{ name: `grok-1`, label: `grok@example.com` }] };
        expect(rail().providers.map((entry) => entry.provider)).toEqual([`gemini`, `claude`, `grok`]);
    });
});

describe(`a standing refusal, whatever the meters say`, () => {
    it(`holds back the account it names`, () => {
        claudeAre({ a: { usage: usage(5) }, fine: { usage: usage(40) } });
        providerRefusals.value = { claude: [{ at: NOW - MINUTE, kind: `entitlement`, message: `Not enabled for this account.`, account: `a` }] };
        expect(rows().map((row) => row.label)).toEqual([`fine`]);
    });

    it(`takes a whole routed pool off when it names none, and says who gives it back or when`, () => {
        googles({ usage: usage(4) }, { usage: usage(11) });
        providerRefusals.value = { gemini: [{ at: NOW - MINUTE, kind: `entitlement`, message: `Not enabled for this project.` }] };
        expect(rail().providers).toEqual([]);
        expect(rail().out[0]?.reason).toBe(`no seat`);
        expect(rail().blocked.map((entry) => [entry.fix, entry.count])).toEqual([[`admin`, 2]]);

        providerRefusals.value = { gemini: [{ at: NOW - MINUTE, kind: `limit`, message: `Quota exceeded for this project.` }] };
        expect([rail().providers, rail().out[0]]).toEqual([[], expect.objectContaining({ reason: `spent`, reopensAt: after(HOUR) })]);
    });

    it(`spends only the pool the refused model runs on`, () => {
        claudeAre({ a: { usage: pools(session(20), week(40), fable(82)) } });
        const refused = (model: string, message: string) => ({
            claude: [{ at: NOW - 30_000, kind: `limit` as const, message, account: `a`, model }],
        });
        providerRefusals.value = refused(`claude-fable-1`, `You've reached your weekly limit for Claude Fable.`);
        expect(rows()[0]?.percent).toBe(40);
        expect(lanes().map((lane) => [lane.scope, lane.percent])).toEqual([
            [undefined, 40],
            [`Fable`, 100],
            [undefined, 20],
        ]);

        claudeAre({ a: { usage: pools(session(88), week(40)) } });
        providerRefusals.value = refused(`claude-haiku-4-5`, `You've reached your 5-hour limit.`);
        expect([rail().providers, rail().out[0]?.reopensAt]).toEqual([[], after(HOUR)]);
    });
});

// A 33-account Google fleet read "1/33" after two untouched accounts were connected: a credential no turn can run on is
// not a spent one, so it stands outside the ratio and is named by what it is missing.
describe(`a credential that needs a person`, () => {
    it.each<[string, Partial<OauthAccount>, CapacityBlocked[`fix`], string, string]>([
        [`an expired sign-in`, { needsReauth: true }, `reconnect`, `needs connecting again`, `sign-in expired`],
        [`a seat its organisation took away`, { seatRefusal: `disabled by your organization` }, `admin`, `no seat`, `disabled by your organization`],
        // A revoked credential is the one a person can fix from here.
        [`both`, { needsReauth: true, seatRefusal: `disabled` }, `reconnect`, `needs connecting again`, `sign-in expired`],
    ])(`is counted apart from the ones that serve, with its fix: %s`, (_name, over, fix, reason, said) => {
        claudeAre({ a: { usage: usage(3), ...over }, own: { usage: usage(60) } });
        const [entry] = rail().providers;
        expect(entry?.rows.map((row) => row.label)).toEqual([`own`]);
        expect([entry?.ready, entry?.total, entry?.blocked]).toEqual([1, 1, 1]);
        expect(rail().blocked).toEqual([{ fix, reason, reasons: [said], count: 1, labels: [`a (${said})`], names: [`a`] }]);
    });

    it(`names a routed provider by what it is missing when nothing it holds can serve, and dates only a bench that lifts`, () => {
        googles({ cooling: { reason: NO_PROJECT } });
        expect(rail().out[0]).toMatchObject({ reason: `needs connecting again`, reopensAt: undefined });
        googles({ cooling: { until: after(HOUR), reason: `Individual quota reached` } });
        expect(rail().out[0]).toMatchObject({ reason: `cooling down`, reopensAt: after(HOUR) });
    });
});

// The oldest reading under the rail's refresh control: one a press cannot move would date the whole fleet, so a
// re-measure that read thirty accounts a second ago still said "10h ago".
describe(`how old the rail says its readings are`, () => {
    const read = (minutesAgo: number, percent = 40, unread?: string): Partial<OauthAccount> => ({
        usage: {
            ...usage(percent),
            measuredAt: NOW - minutesAgo * MINUTE,
            ...(unread === undefined ? {} : { unread: { since: NOW, reason: unread } }),
        },
    });
    const age = (...held: NonNullable<Parameters<typeof chatCapacity>[0]>[number][]): number => (NOW - chatCapacity(held, NOW).measuredAt!) / MINUTE;

    it(`is the oldest of those a press could move`, () => {
        claudeAre({ a: read(1), b: read(600) });
        expect(age()).toBe(600);
        // Held is what the provider said at the last press; past its instant the next one reads that account again.
        expect(age({ provider: `claude`, account: `b`, resumesAt: after(600) })).toBe(1);
        expect(age({ provider: `claude`, account: `b`, resumesAt: after(-1) })).toBe(600);
        claudeAre({ c: read(2), d: { ...read(600), needsReauth: true } });
        expect(age()).toBe(2);
        // Every number stuck is still an age worth printing: a blank would claim nothing was ever read.
        claudeAre({ e: read(60, 40, `HTTP 500`) });
        expect(age()).toBe(60);
    });

    it(`leaves out the ones whose re-read keeps failing, says which and why, and heads no list with their old figure`, () => {
        const why = `Verify your account to continue.`;
        googles(read(1, 25), read(1, 25), read(87, 12, why), read(80, 12, why));
        expect(age()).toBe(1);
        expect(rail().unread).toEqual([{ reason: why, count: 2, labels: [`g3@gmail.com`, `g4@gmail.com`], lastReadAt: NOW - 87 * MINUTE }]);
        expect([rows()[0]?.id, rows()[0]?.percent]).toEqual([`gemini:g1`, 25]);
    });
});

// Many routed sign-ins are one offer to a reader who cannot pick among them. Its one row was once the roomiest account's
// (2026-11-21), so a day spent across thirty sign-ins still read 100% left while any one of them was untouched.
describe(`a routed provider's pool`, () => {
    it(`is one row of what all its accounts have used, less those with no reading or needing a person`, () => {
        googles(
            { usage: usage(44) },
            { usage: usage(4) },
            { usage: usage(100) },
            { usage: usage(0) },
            {},
            { usage: usage(100), cooling: { reason: NO_PROJECT } },
        );
        const [entry] = rail().providers;
        expect(entry).toMatchObject({
            pooled: true,
            ready: 4,
            total: 5,
            blocked: 1,
            hidden: 0,
            rows: [{ label: undefined, account: undefined, percent: 37 }],
        });
        // Each window opened at its own instant, so no one clock paces the sum.
        expect(lanes().map((lane) => [lane.id, lane.percent, lane.pace])).toEqual([[`plan:7d`, 37, undefined]]);
    });

    it(`sums each family on its own, dated by the soonest reset that hands spent room back`, () => {
        const families = (gemini: number, claude: number, resetsAt = after(86_400)) => ({
            usage: pools(week(gemini, { group: GEMINI, resetsAt }), week(claude, { group: THIRD_PARTY })),
        });
        googles(families(0, 100, after(60)), families(60, 100, after(HOUR)), families(0, 100), families(20, 0));
        expect(lanes().map((lane) => [lane.id, lane.percent, lane.resetsAt])).toEqual([
            [`gemini:7d`, 20, after(HOUR)],
            [`3p:7d`, 75, after(400_000)],
        ]);
    });

    // 2026-11-22: Google's quota summary left the week out on fresh sign-ins, which then read it under another key.
    it(`sums one allowance read under an older daemon's name into the same lane`, () => {
        const legacy = legacyUsage({
            measuredAt: NOW - MINUTE,
            windows: [
                {
                    kind: `google:models:3p`,
                    label: `Claude and GPT models`,
                    utilization: 0,
                    periodSeconds: WEEK,
                    resetsAt: after(600_000),
                    gates: { models: [`claude`, `gpt`] },
                },
            ],
        });
        googles({ usage: pools(week(100, { group: THIRD_PARTY, label: `Claude and GPT models · Weekly Limit Remaining` })) }, { usage: legacy });
        expect(lanes().map((lane) => [lane.id, lane.percent])).toEqual([[`3p:7d`, 50]]);
    });

    // 2026-11-25: two ChatGPT Free sign-ins spent for the month beside one Plus with room read "Codex 0%".
    it(`leaves out an allowance only accounts that cannot serve carry, and nests nothing across accounts`, () => {
        const plus = { name: `plus`, label: `plus`, usage: pools(session(26), week(27)) };
        const codexAre = (...free: number[]): void => {
            translatorAccounts.value = {
                ...NO_ROUTED,
                codex: [
                    ...free.map((used, at) => ({
                        name: `free${at}`,
                        label: `free${at}`,
                        usage: pools({ periodSeconds: 30 * 86_400, utilization: used, label: `Monthly · all models` }),
                    })),
                    plus,
                ],
            };
        };
        codexAre(100, 100);
        expect(lanes().map((lane) => [lane.id, lane.percent, lane.depth])).toEqual([
            [`plan:7d`, 27, 0],
            [`plan:5h`, 26, 1],
        ]);
        codexAre(40, 100);
        expect(lanes().map((lane) => [lane.id, lane.percent, lane.depth])).toEqual([
            [`plan:1mo`, 70, 0],
            [`plan:7d`, 27, 0],
            [`plan:5h`, 26, 1],
        ]);
    });

    // 2026-12-24: Google's free accounts meter Gemini by the week, the paid one by five hours, and the spent ones still held a
    // refusal of an early-access model no allowance covers: "wk · Gemini 0%", "5h · Gemini 100%" and "Paper Volcano 0%" at once.
    it(`draws what the accounts with room carry, each family together, and never the spent plans' windows or a refused model`, () => {
        const freeWeek = (used: number, over: Partial<AccountUsage> = {}) => ({
            usage: { ...pools(week(used, { group: GEMINI })), unavailableModels: { models: [`claude`, `gpt`] }, ...over },
        });
        const paid = (gemini: number) => ({
            usage: {
                ...pools(week(0, { group: THIRD_PARTY }), session(0, { group: THIRD_PARTY }), session(gemini, { group: GEMINI })),
                unavailableModels: `none` as const,
            },
        });
        const volcano = (account: string) => ({
            at: NOW - MINUTE,
            kind: `limit` as const,
            message: `Exhausted.`,
            account,
            model: `paper-volcano-eap`,
            resetsAt: after(80_000),
        });
        const drawn = (...accounts: Partial<TranslatorAccount>[]) => {
            googles(...accounts);
            providerRefusals.value = { gemini: [volcano(`g1`), volcano(`g3`)] };
            return lanes().map((lane) => [lane.id, lane.percent, lane.depth]);
        };
        const claude = [
            [`3p:7d`, 0, 0],
            [`3p:5h`, 0, 1],
        ];
        expect(drawn(freeWeek(100), freeWeek(100), paid(6))).toEqual([[`gemini:5h`, 6, 0], ...claude]);
        expect(rail().providers[0]).toMatchObject({ ready: 1, total: 3 });
        // A reading that names a model no window covers leaves its account's verdict unknown, not its Gemini week open.
        expect(drawn(freeWeek(100, { uncovered: [`paper-volcano-eap`] }), freeWeek(100), paid(6))).toEqual([[`gemini:5h`, 6, 0], ...claude]);
        // With no Gemini left anywhere, the family says when the account that still serves gets it back.
        expect(drawn(freeWeek(100), freeWeek(100), paid(100))[0]).toEqual([`gemini:5h`, 100, 0]);
        expect(drawn(freeWeek(50), freeWeek(100), paid(6))).toEqual([[`gemini:7d`, 75, 0], [`gemini:5h`, 6, 0], ...claude]);
    });

    it(`counts a session inside a spent week as spent, and draws none where that is the only account's`, () => {
        const plus = (at: number, ...specs: readonly Pool[]) => ({ name: `plus${at}`, label: `plus${at}`, usage: pools(...specs) });
        const [spent, open] = [plus(1, week(100), session(0)), plus(2, week(50), session(80))];
        translatorAccounts.value = { ...NO_ROUTED, codex: [spent, open] };
        expect(lanes().map((lane) => [lane.id, lane.percent])).toEqual([
            [`plan:7d`, 75],
            [`plan:5h`, 90],
        ]);
        googles({ usage: pools(week(100, { group: THIRD_PARTY }), session(0, { group: THIRD_PARTY }), week(20, { group: GEMINI })) });
        expect(lanes().map((lane) => lane.id)).toEqual([`gemini:7d`, `3p:7d`]);
    });

    it(`draws a refused model's own pool only where the account publishes no allowance`, () => {
        const id = `refused:claude-opus-4-6-thinking`;
        const opus: Pool = {
            group: { id, label: `Claude Opus 4.6 Thinking`, gates: { models: [`claude-opus-4-6-thinking`] } },
            id,
            utilization: 100,
        };
        for (const claudeUse of [100, 30]) {
            googles({ usage: pools(week(claudeUse, { group: THIRD_PARTY }), week(10, { group: GEMINI }), opus) });
            expect(lanes().map((lane) => lane.id)).toEqual([`gemini:7d`, `3p:7d`]);
        }
        // Devin and Cursor publish nothing, so a refused model is all there is to say about one of their accounts.
        translatorAccounts.value = NO_ROUTED;
        providerAccounts.value = { devin: [{ id: `d`, label: `d`, connectedAt: 0, usage: { ...pools(opus), uncovered: [`swe-2`] } }] };
        expect(rail({ provider: `devin`, account: `d` }).out.map((entry) => [entry.provider, entry.reopensAt])).toEqual([[`devin`, after(HOUR)]]);
    });

    it(`draws no family the account cannot run, whatever old cooldown names it`, () => {
        googles({
            usage: { ...pools(week(28, { group: GEMINI })), unavailableModels: { models: [`claude`, `gpt`] } },
            cooldowns: [{ model: `claude-opus-5-5`, until: after(300_000) }],
        });
        expect(lanes().map((lane) => lane.id)).toEqual([`gemini:7d`]);
    });
});

describe(`the account the chat beside the rail is on`, () => {
    const five = () => Object.fromEntries([1, 2, 3, 4, 5].map((at) => [`a${at}`, { usage: usage(at * 5) }]));
    const drawn = (account: string | undefined) => {
        const [entry] = rail({ provider: `claude`, account }).providers;
        return [entry?.rows.map((row) => `${row.label}${row.mine ? `*` : ``}${row.serves ? `` : ` out`}`), entry?.hidden, entry?.mine];
    };

    // Left out for having no room, the chat's own account was nowhere in the column, and another row wore its mark (2026-12-24).
    it(`is drawn and marked past the cap of three, and spent, counted as none of those with room`, () => {
        claudeAre({ ...five(), own: { usage: usage(100) } });
        expect(drawn(`a1`)).toEqual([[`a1*`, `a2`, `a3`], 2, true]);
        expect(drawn(`a5`)).toEqual([[`a1`, `a2`, `a5*`], 2, true]);
        expect(drawn(`own`)).toEqual([[`a1`, `a2`, `own* out`], 3, true]);
        // On Auto, or gone from the list, no row is the chat's.
        expect(drawn(undefined)).toEqual([[`a1`, `a2`, `a3`], 2, true]);
        expect(drawn(`gone`)).toEqual([[`a1`, `a2`, `a3`], 2, false]);
    });

    it(`says what it is missing where a person has to act, rather than its last figure`, () => {
        claudeAre({ a: { usage: usage(20) }, b: { usage: usage(30), needsReauth: true } });
        expect(rows({ provider: `claude`, account: `b` }).at(-1)).toMatchObject({
            label: `b`,
            mine: true,
            lanes: [],
            note: accountFixLabel(`reconnect`),
        });
    });

    it(`is the one row of a subscription, or the line of a provider that is out`, () => {
        claudeAre({ a: { usage: usage(100) } });
        googles({ usage: usage(10) }, { usage: usage(30) });
        expect(rows({ provider: `gemini`, account: undefined }).map((row) => [row.account, row.mine])).toEqual([[undefined, true]]);
        expect([rail({ provider: `claude`, account: `a` }), rail()].map((capacity) => capacity.out[0]?.mine)).toEqual([true, false]);
    });
});

describe(`the allowances behind one account`, () => {
    // Labels are translated while group and window names are data: Polish must nest and scope the same.
    it.each([`en`, `pl`] as const)(`draws the longest first with each inside the one it spends into, read in %s`, async (locale) => {
        await setLocale(locale);
        try {
            claudeAre({ a: { usage: pools(session(58), week(73), week(84, { gates: { models: [`opus`] } }), fable(100)) } });
            expect(rows()[0]?.label).toBeUndefined();
            expect(lanes().map((lane) => [lane.short, lane.scope, lane.percent, lane.depth])).toEqual([
                [`wk`, undefined, 73, 0],
                [`wk`, `Fable`, 100, 1],
                [`wk`, `Opus`, 84, 1],
                [`5h`, undefined, 58, 1],
            ]);
        } finally {
            await setLocale(`en`);
        }
    });

    it(`leaves out what says nothing: a surface no turn runs on, a model's untouched pool under one for every model`, () => {
        const cowork: GroupSpec = { id: `surface:cowork`, label: `Cowork`, gates: `none` };
        const sonnet = week(1, { label: `Sonnet`, gates: { models: [`Sonnet`] } });
        claudeAre({ a: { usage: pools(week(12), fable(0.4), sonnet, week(99, { group: cowork, label: `Cowork` })) } });
        expect(lanes().map((lane) => lane.scope)).toEqual([undefined, `Sonnet`]);
        googles({ usage: pools(week(0, { group: GEMINI }), week(0, { group: THIRD_PARTY })) });
        expect(rail().providers.find((entry) => entry.provider === `gemini`)?.rows[0]?.lanes).toHaveLength(2);
    });

    it(`nests every stated period, keeps families apart, and names a window of no stated length by its label`, () => {
        translatorAccounts.value = {
            ...NO_ROUTED,
            kimi: [
                { name: `k`, label: `k`, usage: pools(week(40), { periodSeconds: 12 * HOUR, label: `12-hour window`, utilization: 55 }, session(5)) },
            ],
        };
        expect(lanes().map((lane) => [lane.short, lane.depth])).toEqual([
            [`wk`, 0],
            [`12h`, 1],
            [`5h`, 2],
        ]);
        googles({ usage: pools(week(20, { group: THIRD_PARTY }), session(40, { group: THIRD_PARTY }), { group: GEMINI, utilization: 10 }) });
        expect(lanes().map((lane) => [lane.id, lane.short, lane.scope, lane.depth, lane.within])).toEqual([
            [`gemini`, `Gemini models`, undefined, 0, undefined],
            [`3p:7d`, `wk`, `Claude and GPT`, 0, undefined],
            [`3p:5h`, `5h`, undefined, 1, `Weekly · Claude and GPT models`],
        ]);
    });
});

it(`stands the rail beside the panes only once none of them pays for it with its reading measure`, () => {
    const LIST = 320;
    const FITS = PANE_COMFORT_PX + LIST + CAPACITY_RAIL_PX;
    expect([FITS, FITS - 1, 0].map((panel) => railFitsBeside(panel, LIST, 1))).toEqual([true, false, false]);
    expect(railFitsBeside(FITS, LIST + 1, 1)).toBe(false);
    expect([FITS + PANE_COMFORT_PX, FITS + PANE_COMFORT_PX - 1].map((panel) => railFitsBeside(panel, LIST, 2))).toEqual([true, false]);
});

it(`has something to show for a subscription alone, as for an account`, () => {
    expect(hasCapacity()).toBe(false);
    googles({ usage: usage(4) });
    expect(hasCapacity()).toBe(true);
    translatorAccounts.value = NO_ROUTED;
    claudeAre({ a: {} });
    expect(hasCapacity()).toBe(true);
});
