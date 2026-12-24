import { setLocale } from "@intentic/ui/i18n";
import type { AccountUsage, ProviderRefusal, TranslatorAccount, TranslatorAccounts } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, GOOGLE_GEMINI_GROUP, GOOGLE_THIRD_PARTY_GROUP, type GroupSpec, legacyUsage, type MeterSpec, PLAN_GROUP } from "@intentic/sandbox-contract/models/allowances";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { chatCapacity, hasCapacity } from "./chatCapacity";
import { CAPACITY_RAIL_PX, PANE_COMFORT_PX, railFitsBeside } from "./railWidth";
import { providerAccounts, providerRefusals, translatorAccounts, usageByAccount } from "../../../../models/providers/providerAccounts";
import { accountFixLabel } from "../../../../models/providers/usage/usageStatus";

// The rail's offers all have published room, and everything it withholds is accounted for: spent, refused, dropped,
// pooled, or left unknown by an allowance the provider does not publish.

// The real clock, to the second: a row draws its reading as it stands at that clock (usageAt), whatever instant the rail
// is asked at, so a fixture set at a fixed date lapses once the calendar passes its resets.
const NOW = Math.floor(Date.now() / 1000) * 1000;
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

// Always a fresh reading; staleness is usageStatus's concern, not this helper's.
const usage = (percent: number, resetsAt = after(3_600)): AccountUsage => ({
    measuredAt: NOW - 60_000,
    groups: [{ id: PLAN_GROUP, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: WEEK, utilization: percent, resetsAt, gates: `all` }] }],
});

const claude = (over: Partial<OauthAccount>): OauthAccount => ({ id: `acc`, label: `first@example.com`, connectedAt: 0, ...over });

const google = (index: number, percent: number): TranslatorAccount => ({
    name: `gemini-${index}`,
    label: `radarsuspam${index}@gmail.com`,
    usage: usage(percent),
});

afterEach(() => {
    providerAccounts.value = {};
    translatorAccounts.value = NO_ROUTED;
    providerRefusals.value = {};
    usageByAccount.value = {};
});

describe(`what the rail offers`, () => {
    it(`lists the accounts with room, roomiest first, and holds back the ones that are spent`, () => {
        providerAccounts.value = {
            claude: [
                claude({ id: `a`, label: `busy@example.com`, usage: usage(62) }),
                claude({ id: `b`, label: `spent@example.com`, usage: usage(100) }),
                claude({ id: `c`, label: `fresh@example.com`, usage: usage(8) }),
            ],
        };
        translatorAccounts.value = NO_ROUTED;

        const [entry] = chatCapacity([], NOW).providers;
        expect(entry?.rows.map((row) => row.label)).toEqual([`fresh@example.com`, `busy@example.com`]);
        expect([entry?.ready, entry?.total]).toEqual([2, 3]);
        expect(chatCapacity([], NOW).out).toEqual([]);
    });

    it(`keeps offering an account until its pool is exhausted, not from the moment it turns red`, () => {
        providerAccounts.value = { claude: [claude({ id: `a`, label: `edge`, usage: usage(99) })] };
        expect(chatCapacity([], NOW).providers[0]?.rows[0]?.percent).toBe(99);

        providerAccounts.value = { claude: [claude({ id: `a`, label: `edge`, usage: usage(100) })] };
        expect(chatCapacity([], NOW).providers).toEqual([]);
    });

    it.each([99.1, 99.5, 99.99, 99.9999])(`keeps native and routed accounts with %s%% usage available with their exact remainder`, (percent) => {
        providerAccounts.value = { claude: [claude({ id: `edge`, usage: usage(percent) })] };
        translatorAccounts.value = { ...NO_ROUTED, gemini: [google(1, percent)] };
        const capacity = chatCapacity([], NOW);
        expect(capacity.providers.map((entry) => [entry.provider, entry.ready, entry.rows[0]?.percent])).toEqual([
            [`claude`, 1, percent],
            [`gemini`, 1, percent],
        ]);
        expect(capacity.out).toEqual([]);
    });

    it(`keeps an account whose per-model slice is spent, and ranks it by what still gates every turn`, () => {
        providerAccounts.value = {
            claude: [
                claude({
                    id: `a`,
                    label: `metered@example.com`,
                    usage: {
                        measuredAt: NOW - 60_000,
                        groups: allowanceGroups([
                            { group: PLAN, periodSeconds: 5 * HOUR, utilization: 58, resetsAt: after(3_600) },
                            { group: PLAN, periodSeconds: WEEK, utilization: 73, resetsAt: after(400_000) },
                            { group: PLAN, periodSeconds: WEEK, label: `Fable`, utilization: 100, resetsAt: after(400_000), gates: { models: [`Fable`] } },
                        ]),
                    },
                }),
            ],
        };

        const [entry] = chatCapacity([], NOW).providers;
        expect(entry?.rows[0]?.percent).toBe(73);
        // The week holds both the Fable slice and the session, so they hang under it, the spent slice first.
        expect(entry?.rows[0]?.lanes.map((lane) => [lane.short, lane.scope, lane.percent, lane.depth, lane.within])).toEqual([
            [`wk`, undefined, 73, 0, undefined],
            [`wk`, `Fable`, 100, 1, `Weekly · all models`],
            [`5h`, undefined, 58, 1, `Weekly · all models`],
        ]);
        expect(chatCapacity([], NOW).out).toEqual([]);
    });

    it(`drops an account whose all-models pool is exhausted, however much room its slices have`, () => {
        providerAccounts.value = {
            claude: [
                claude({
                    id: `a`,
                    label: `throttled@example.com`,
                    usage: {
                        measuredAt: NOW - 60_000,
                        groups: allowanceGroups([
                            { group: PLAN, periodSeconds: 5 * HOUR, utilization: 100, resetsAt: after(3_600) },
                            { group: PLAN, periodSeconds: WEEK, label: `Fable`, utilization: 4, resetsAt: after(400_000), gates: { models: [`Fable`] } },
                        ]),
                    },
                }),
            ],
        };

        const capacity = chatCapacity([], NOW);
        expect(capacity.providers).toEqual([]);
        expect(capacity.out[0]).toMatchObject({ reason: `spent`, reopensAt: after(3_600) });
    });

    it(`reads a plan with no all-models pool by its roomiest family`, () => {
        const families = (gemini: number, thirdParty: number): AccountUsage => ({
            measuredAt: NOW - 60_000,
            groups: allowanceGroups([
                { group: GEMINI, periodSeconds: WEEK, label: `Gemini Models · Weekly`, utilization: gemini, resetsAt: after(400_000) },
                { group: THIRD_PARTY, periodSeconds: WEEK, label: `Claude and GPT Models · Weekly`, utilization: thirdParty, resetsAt: after(400_000) },
            ]),
        });

        translatorAccounts.value = { ...NO_ROUTED, gemini: [{ name: `gemini-1`, label: `one@gmail.com`, usage: families(100, 21) }] };
        expect(chatCapacity([], NOW).providers[0]?.rows[0]?.percent).toBe(21);

        translatorAccounts.value = { ...NO_ROUTED, gemini: [{ name: `gemini-1`, label: `one@gmail.com`, usage: families(100, 100) }] };
        expect(chatCapacity([], NOW).providers).toEqual([]);
    });

    it(`collapses fully spent published allowances without dating them by a capped session`, () => {
        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [
                {
                    name: `gemini-1`,
                    label: `one@gmail.com`,
                    usage: {
                        measuredAt: NOW - 60_000,
                        // The unmeasured model leaves the service verdict unknown. It does not make the published bars useful.
                        uncovered: [`gemini-unmeasured`],
                        groups: allowanceGroups([
                            { group: THIRD_PARTY, periodSeconds: WEEK, utilization: 100, resetsAt: after(400_000) },
                            { group: THIRD_PARTY, periodSeconds: 5 * HOUR, utilization: 0, resetsAt: after(1_000) },
                            { group: GEMINI, periodSeconds: WEEK, utilization: 100, resetsAt: after(200_000) },
                        ]),
                    },
                },
            ],
        };

        const capacity = chatCapacity([], NOW);
        expect(capacity.providers).toEqual([]);
        expect(capacity.out[0]).toMatchObject({ reason: `spent`, reopensAt: after(200_000) });
    });

    it(`does not call rounded 100s exhausted`, () => {
        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [
                {
                    name: `gemini-1`,
                    label: `one@gmail.com`,
                    usage: {
                        measuredAt: NOW - 60_000,
                        uncovered: [`gemini-unmeasured`],
                        groups: allowanceGroups([
                            { group: THIRD_PARTY, periodSeconds: WEEK, utilization: 100, rounded: true, resetsAt: after(400_000) },
                            { group: GEMINI, periodSeconds: WEEK, utilization: 100, rounded: true, resetsAt: after(200_000) },
                        ]),
                    },
                },
            ],
        };

        expect(chatCapacity([], NOW).providers).toHaveLength(1);
        expect(chatCapacity([], NOW).out).toEqual([]);
    });

    it(`offers an account with no reading, and says which kind of nothing it has`, () => {
        providerAccounts.value = { claude: [claude({ id: `a`, label: `unread` })] };
        const [entry] = chatCapacity([], NOW).providers;
        expect(entry?.rows[0]).toMatchObject({ percent: undefined, note: `no reading yet` });
    });
});

describe(`what cannot serve a turn, whatever its pools say`, () => {
    it(`holds back the account a standing refusal names, however much room it reports`, () => {
        providerAccounts.value = {
            claude: [claude({ id: `a`, label: `turned-away`, usage: usage(5) }), claude({ id: `b`, label: `fine`, usage: usage(40) })],
        };
        providerRefusals.value = {
            claude: [{ at: NOW - 60_000, kind: `entitlement`, message: `Claude Code is not enabled for this account.`, account: `a` }],
        };

        const [entry] = chatCapacity([], NOW).providers;
        expect(entry?.rows.map((row) => row.label)).toEqual([`fine`]);
    });

    // A routed refusal without an account name drops the whole pool, and says who can give it back: an entitlement
    // refusal is somebody switching the seat off, whatever the pool's meters say.
    it(`takes a whole routed pool off the list when its refusal names no account`, () => {
        translatorAccounts.value = { ...NO_ROUTED, gemini: [google(1, 4), google(2, 11)] };
        providerRefusals.value = {
            gemini: [{ at: NOW - 60_000, kind: `entitlement`, message: `Gemini for Google Cloud has not been enabled for this project.` }],
        };

        const capacity = chatCapacity([], NOW);
        expect(capacity.providers).toEqual([]);
        expect(capacity.out.map((entry) => entry.reason)).toEqual([`no seat`]);
        expect(capacity.blocked.map((entry) => [entry.fix, entry.count])).toEqual([[`admin`, 2]]);
    });

    // Reads as spent rather than as a refusal; the pin is shared with usageStatus so this cannot disagree with the
    // composer.
    it(`dates the return of a routed pool whose refusal was a spent quota`, () => {
        translatorAccounts.value = { ...NO_ROUTED, gemini: [google(1, 4)] };
        providerRefusals.value = { gemini: [{ at: NOW - 60_000, kind: `limit`, message: `Quota exceeded for this project.` }] };

        const capacity = chatCapacity([], NOW);
        expect(capacity.providers).toEqual([]);
        expect(capacity.out[0]).toMatchObject({ reason: `spent`, reopensAt: after(3_600) });
    });

    // The refusal pins to spent only the pool whose model matches; other pools on the account are unaffected.
    it(`keeps an account whose standing limit refusal pinned a per-model slice`, () => {
        providerAccounts.value = {
            claude: [
                claude({
                    id: `a`,
                    label: `metered@example.com`,
                    usage: {
                        measuredAt: NOW - 60_000,
                        groups: allowanceGroups([
                            { group: PLAN, periodSeconds: 5 * HOUR, utilization: 20, resetsAt: after(3_600) },
                            { group: PLAN, periodSeconds: WEEK, utilization: 40, resetsAt: after(400_000) },
                            { group: PLAN, periodSeconds: WEEK, label: `Fable`, utilization: 82, resetsAt: after(400_000), gates: { models: [`Fable`] } },
                        ]),
                    },
                }),
            ],
        };
        providerRefusals.value = {
            claude: [{
                at: NOW - 30_000,
                kind: `limit`,
                message: `You've reached your weekly limit for Claude Fable.`,
                account: `a`,
                model: `claude-fable-1`,
            }],
        };

        const [entry] = chatCapacity([], NOW).providers;
        expect(entry?.rows[0]).toMatchObject({ percent: 40 });
        expect(entry?.rows[0]?.lanes.map((lane) => [lane.scope, lane.percent, lane.depth])).toEqual([
            [undefined, 40, 0],
            [`Fable`, 100, 1],
            [undefined, 20, 1],
        ]);
    });

    it(`drops an account whose standing limit refusal pinned a pool that gates every model`, () => {
        providerAccounts.value = {
            claude: [
                claude({
                    id: `a`,
                    label: `throttled@example.com`,
                    usage: {
                        measuredAt: NOW - 60_000,
                        groups: allowanceGroups([
                            { group: PLAN, periodSeconds: 5 * HOUR, utilization: 88, resetsAt: after(3_600) },
                            { group: PLAN, periodSeconds: WEEK, utilization: 40, resetsAt: after(400_000) },
                        ]),
                    },
                }),
            ],
        };
        providerRefusals.value = {
            claude: [{ at: NOW - 30_000, kind: `limit`, message: `You've reached your 5-hour limit.`, account: `a`, model: `claude-haiku-4-5` }],
        };

        const capacity = chatCapacity([], NOW);
        expect(capacity.providers).toEqual([]);
        expect(capacity.out[0]).toMatchObject({ reason: `spent`, reopensAt: after(3_600) });
    });

    it(`holds back a credential that can no longer be refreshed, and counts it where the fix is`, () => {
        providerAccounts.value = { claude: [claude({ id: `a`, label: `expired`, usage: usage(3), needsReauth: true })] };
        const capacity = chatCapacity([], NOW);
        expect(capacity.providers).toEqual([]);
        expect(capacity.blocked).toEqual([{ fix: `reconnect`, reason: `needs connecting again`, reasons: [`sign-in expired`], count: 1, labels: [`expired (sign-in expired)`], names: [`expired`] }]);
        expect(capacity.out[0]?.reason).toBe(`needs connecting again`);
    });

    // An organisation can take a seat away while the account still signs in and its pools still read: the bars it
    // last drew are true of a plan no turn can reach, so drawing them offered room that did not exist.
    it(`holds back an account that lost its seat, whatever its pools say, and says no sign-in fixes it`, () => {
        providerAccounts.value = {
            claude: [
                claude({ id: `a`, label: `team@example.com`, usage: usage(20), seatRefusal: `Your organization has disabled Claude Code` }),
                claude({ id: `b`, label: `own@example.com`, usage: usage(60) }),
            ],
        };

        const capacity = chatCapacity([], NOW);
        const [entry] = capacity.providers;
        expect(entry?.rows.map((row) => row.label)).toEqual([`own@example.com`]);
        expect([entry?.ready, entry?.total, entry?.blocked]).toEqual([1, 1, 1]);
        expect(capacity.blocked).toEqual([
            { fix: `admin`, reason: `no seat`, reasons: [`Your organization has disabled Claude Code`], count: 1, labels: [`team@example.com (Your organization has disabled Claude Code)`], names: [`team@example.com`] },
        ]);
    });

    // A revoked credential is the one a person can fix from here, so it names the account first.
    it(`names an expired sign-in before a lost seat on the same account`, () => {
        providerAccounts.value = { claude: [claude({ id: `a`, label: `both`, needsReauth: true, seatRefusal: `disabled` })] };
        expect(chatCapacity([], NOW).blocked).toEqual([{ fix: `reconnect`, reason: `needs connecting again`, reasons: [`sign-in expired`], count: 1, labels: [`both (sign-in expired)`], names: [`both`] }]);
    });

    // What a 33-account Google fleet did to a reader: two accounts with untouched allowances were connected, no
    // percentage moved, and the only thing that changed was the bottom half of "1/33". A credential no turn can run
    // on is not a spent one.
    it(`keeps a credential nothing can run on out of the ratio, and names what it is missing`, () => {
        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [google(1, 4), google(2, 100), { name: `gemini-3`, label: `new@gmail.com`, cooling: { reason: NO_PROJECT } }],
        };

        const capacity = chatCapacity([], NOW);
        const [entry] = capacity.providers;
        expect([entry?.ready, entry?.total, entry?.blocked]).toEqual([1, 2, 1]);
        expect(capacity.blocked).toEqual([{ fix: `reconnect`, reason: `needs connecting again`, reasons: [NO_PROJECT], count: 1, labels: [`new@gmail.com (${NO_PROJECT})`], names: [`new@gmail.com`] }]);
    });

    // "Cooling down" promises a wait that fixes it; nothing about a missing project is waiting for anything.
    it(`says what a provider is missing when nothing it holds can serve, and still dates a bench that will lift`, () => {
        translatorAccounts.value = { ...NO_ROUTED, gemini: [{ name: `gemini-1`, label: `new@gmail.com`, cooling: { reason: NO_PROJECT } }] };
        expect(chatCapacity([], NOW).out[0]).toMatchObject({ reason: `needs connecting again`, reopensAt: undefined });

        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [{ name: `gemini-1`, label: `busy@gmail.com`, cooling: { until: after(3_600), reason: `Individual quota reached` } }],
        };
        expect(chatCapacity([], NOW).out[0]).toMatchObject({ reason: `cooling down`, reopensAt: after(3_600) });
    });
});

// The age the rail prints beside its refresh control is the oldest reading under it, which is what lets one account
// pin it: a dead credential is named by what it is missing, never by a figure, so dating the drawn bars by ITS last
// reading made a re-measure that worked look like a control that did nothing.
describe(`how old the rail says its readings are`, () => {
    it(`dates itself by the oldest reading it rests something on, not by a credential nothing can run on`, () => {
        providerAccounts.value = {
            claude: [
                claude({ id: `a`, label: `live@example.com`, usage: { ...usage(40), measuredAt: NOW - 120_000 } }),
                claude({ id: `b`, label: `expired@example.com`, needsReauth: true, usage: { ...usage(12), measuredAt: NOW - 10 * 3_600_000 } }),
            ],
        };

        expect(chatCapacity([], NOW).measuredAt).toBe(NOW - 120_000);
        // And the expired sign-in is still accounted for, in the words of what it is missing.
        expect(chatCapacity([], NOW).blocked).toEqual([
            { fix: `reconnect`, reason: `needs connecting again`, reasons: [`sign-in expired`], count: 1, labels: [`expired@example.com (sign-in expired)`], names: [`expired@example.com`] },
        ]);
    });

    it(`keeps the oldest reading of an account it is still drawing, however stale`, () => {
        providerAccounts.value = {
            claude: [
                claude({ id: `a`, label: `fresh@example.com`, usage: { ...usage(40), measuredAt: NOW - 60_000 } }),
                claude({ id: `b`, label: `stuck@example.com`, usage: { ...usage(74), measuredAt: NOW - 10 * 3_600_000 } }),
            ],
        };

        // Both are drawn, so the age qualifies the older one: this is the reading a press could not move.
        expect(chatCapacity([], NOW).measuredAt).toBe(NOW - 10 * 3_600_000);
    });

    // A provider that is rate-limiting one account freezes that account's age for as long as it holds. Left in the
    // reckoning it dates the whole fleet, so a re-measure that read thirty accounts a second ago still says "10h ago" —
    // the control reads as broken, and the one line that explains it only appears after the press.
    it(`leaves out an account whose provider is holding reads off, since no press can move its age`, () => {
        providerAccounts.value = {
            claude: [
                claude({ id: `a`, label: `live@example.com`, usage: { ...usage(40), measuredAt: NOW - 60_000 } }),
                claude({ id: `b`, label: `stuck@example.com`, usage: { ...usage(74), measuredAt: NOW - 10 * 3_600_000 } }),
            ],
        };
        const held = [{ provider: `claude`, account: `b`, resumesAt: NOW / 1_000 + 600 }];

        expect(chatCapacity(held, NOW).measuredAt).toBe(NOW - 60_000);
        // Held is what the provider said at the last press; once its instant has passed the next trigger reads that
        // account, so the claim is over and its age counts again.
        expect(chatCapacity([{ ...held[0]!, resumesAt: NOW / 1_000 - 1 }], NOW).measuredAt).toBe(NOW - 10 * 3_600_000);
    });

    // The reproduction: 31 Google accounts, four of which Google started answering "Verify your account to continue."
    // The daemon now marks such a snapshot (`unread`) whatever the refusal was, so the rail leaves it out of the age by
    // that one fact instead of by a list of known reasons, and names it with the provider's words rather than silently.
    it(`leaves out any reading whose re-read keeps failing, and says which and why`, () => {
        const stuck = (index: number): TranslatorAccount => ({
            ...google(index, 12),
            usage: { ...usage(12), measuredAt: NOW - 87 * 60_000, unread: { since: NOW - 80 * 60_000, reason: `Verify your account to continue.` } },
        });
        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [...Array.from({ length: 27 }, (_, index) => google(index, 25)), stuck(90), stuck(91), stuck(92), stuck(93)],
        };

        const capacity = chatCapacity([], NOW);
        expect(capacity.measuredAt).toBe(NOW - 60_000);
        expect(capacity.unread).toEqual([
            {
                reason: `Verify your account to continue.`,
                count: 4,
                labels: [`radarsuspam90@gmail.com`, `radarsuspam91@gmail.com`, `radarsuspam92@gmail.com`, `radarsuspam93@gmail.com`],
                lastReadAt: NOW - 87 * 60_000,
            },
        ]);
        // Nor does one head Google's list: its 12% is a floor from before it stopped, roomier only because it is old.
        expect([capacity.providers[0]?.rows[0]?.id, capacity.providers[0]?.rows[0]?.percent]).toEqual([`gemini:gemini-0`, 25]);
    });

    // Every number stuck is still an age worth printing: leaving the control blank would claim nothing was ever read.
    it(`falls back to the oldest reading when none of them can move`, () => {
        providerAccounts.value = {
            claude: [claude({ id: `a`, label: `only@example.com`, usage: { ...usage(40), measuredAt: NOW - 3_600_000, unread: { since: NOW, reason: `HTTP 500` } } })],
        };

        expect(chatCapacity([], NOW).measuredAt).toBe(NOW - 3_600_000);
    });
});

describe(`what the rail says about what it is not offering`, () => {
    // An absent provider could mean spent-until-later or never-connected; the footnote is what tells those apart.
    it(`names a spent provider and the instant it comes back`, () => {
        providerAccounts.value = { claude: [claude({ id: `a`, label: `spent`, usage: usage(100, after(90_000)) })] };
        expect(chatCapacity([], NOW).out).toEqual([
            { provider: `claude`, label: `Claude Code`, reason: `spent`, reopensAt: after(90_000), detail: undefined, mine: false },
        ]);
    });

    it(`dates the return from the pool that is actually spent, not the soonest one on the account`, () => {
        providerAccounts.value = {
            claude: [
                claude({
                    id: `a`,
                    label: `spent`,
                    usage: {
                        measuredAt: NOW - 60_000,
                        groups: allowanceGroups([
                            { group: PLAN, periodSeconds: 5 * HOUR, utilization: 20, resetsAt: after(3_600) },
                            { group: PLAN, periodSeconds: WEEK, utilization: 100, resetsAt: after(400_000) },
                        ]),
                    },
                }),
            ],
        };
        expect(chatCapacity([], NOW).out[0]?.reopensAt).toBe(after(400_000));
    });

    // Before 2026-11-19 such an account was out with no instant to offer. The rule now takes a reading as it stands at the
    // instant judged: a pool past its reset has reset, and a reading with no window left current says nothing, so the
    // account is back among those a turn may try rather than out until an instant that has already gone.
    it(`reads a spent pool whose reset has already passed as reset, never out until an instant already gone`, () => {
        providerAccounts.value = { claude: [claude({ id: `a`, label: `spent`, usage: usage(100, Math.floor(NOW / 1000) - 60) })] };
        expect(chatCapacity([], NOW).out).toEqual([]);
    });
});

describe(`a pool nobody picks among`, () => {
    // Many routed sign-ins are one offer to a reader who cannot act on any of them individually.
    // Before 2026-11-21 the pool's one row was its roomiest account's, so a day spent across thirty sign-ins still read
    // 100% left while any one of them was untouched. The row is the pool's total: the spent account counts too.
    it(`stands a routed provider's whole pool in for by what all its accounts have used together`, () => {
        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [google(1, 44), google(2, 4), google(3, 100), google(4, 30), google(5, 12)],
        };

        const [entry] = chatCapacity([], NOW).providers;
        expect(entry?.pooled).toBe(true);
        expect(entry?.rows).toHaveLength(1);
        expect(entry?.rows[0]).toMatchObject({ label: undefined, identity: undefined, percent: 38 });
        expect(entry?.rows[0]?.lanes.map((lane) => [lane.id, lane.percent, lane.pace])).toEqual([[`plan:7d`, 38, undefined]]);
        expect([entry?.ready, entry?.total, entry?.hidden]).toEqual([4, 5, 0]);
    });

    it(`sums each family's allowance on its own, so one untouched account no longer reads as the whole pool unused`, () => {
        const families = (index: number, gemini: number, claudeUse: number, resetsAt = after(86_400)): TranslatorAccount => ({
            name: `gemini-${index}`,
            label: `radarsuspam${index}@gmail.com`,
            usage: {
                measuredAt: NOW - 60_000,
                groups: allowanceGroups([
                    { group: GEMINI, periodSeconds: WEEK, label: `Weekly · Gemini models`, utilization: gemini, resetsAt },
                    { group: THIRD_PARTY, periodSeconds: WEEK, label: `Weekly · Claude and GPT-OSS`, utilization: claudeUse, resetsAt: after(400_000) },
                ]),
            },
        });
        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [families(1, 0, 100), families(2, 60, 100, after(3_600)), families(3, 0, 100), families(4, 20, 0)],
        };

        const lanes = chatCapacity([], NOW).providers[0]?.rows[0]?.lanes ?? [];
        expect(Object.fromEntries(lanes.map((lane) => [lane.id, lane.percent]))).toEqual({ "gemini:7d": 20, "3p:7d": 75 });
        // The soonest reset that hands spent room back, not an untouched account's.
        expect(lanes.find((lane) => lane.id === `gemini:7d`)?.resetsAt).toBe(after(3_600));
    });

    // 2026-11-22: Google's quota summary left the Claude and GPT week out on four fresh sign-ins, which then read it off
    // the per-model view under another key; unified onto one window id (`3p:7d`), including via `legacyUsage`, they sum into one lane.
    it(`sums one allowance across accounts that name it differently, into one lane`, () => {
        const claudeAndGpt = { models: [`claude`, `gpt`] };
        const summarised = (index: number): TranslatorAccount => ({
            name: `gemini-${index}`,
            label: `radarsuspam${index}@gmail.com`,
            usage: {
                measuredAt: NOW - 60_000,
                groups: allowanceGroups([
                    { group: THIRD_PARTY, label: `Claude and GPT models · Weekly Limit Remaining`, utilization: 100, periodSeconds: WEEK, resetsAt: after(400_000) },
                    { group: GEMINI, label: `Gemini models`, periodSeconds: WEEK, resetsAt: after(500_000), utilization: 40 },
                ]),
            },
        });
        const fresh: TranslatorAccount = {
            name: `gemini-4`,
            label: `radarsuspam4@gmail.com`,
            usage: legacyUsage({
                measuredAt: NOW - 60_000,
                windows: [
                    { kind: `google:models:3p`, label: `Claude and GPT models`, utilization: 0, periodSeconds: WEEK, resetsAt: after(600_000), gates: claudeAndGpt },
                    { kind: `google:models:gemini`, label: `Gemini models`, utilization: 40, periodSeconds: WEEK, resetsAt: after(500_000), gates: { models: [`gemini`] } },
                ],
            }),
        };
        translatorAccounts.value = { ...NO_ROUTED, gemini: [summarised(1), summarised(2), summarised(3), fresh] };

        const lanes = chatCapacity([], NOW).providers[0]?.rows[0]?.lanes ?? [];
        expect(lanes.map((lane) => [lane.id, lane.percent, lane.resetsAt])).toEqual([
            [`gemini:7d`, 40, after(500_000)],
            [`3p:7d`, 75, after(400_000)],
        ]);
    });

    // 2026-11-25: two ChatGPT Free sign-ins spent for the month beside one Plus with room. The month, carried only by the
    // spent two, headed the row at 0% with the Plus's week and session drawn inside it, so the folded rail read "Codex 0%".
    it(`leaves out an allowance only accounts that cannot serve carry, and nests nothing across accounts`, () => {
        const free = (index: number, used: number): TranslatorAccount => ({
            name: `codex-free-${index}`,
            label: `free${index}@example.com`,
            usage: {
                measuredAt: NOW - 60_000,
                groups: allowanceGroups([{ group: PLAN, label: `Monthly · all models`, utilization: used, periodSeconds: 2_592_000, resetsAt: after(2_000_000) }]),
            },
        });
        const plus: TranslatorAccount = {
            name: `codex-plus`,
            label: `plus@example.com`,
            usage: {
                measuredAt: NOW - 60_000,
                groups: allowanceGroups([
                    { group: PLAN, utilization: 26, periodSeconds: 5 * HOUR, resetsAt: after(1_000) },
                    { group: PLAN, utilization: 27, periodSeconds: WEEK, resetsAt: after(400_000) },
                ]),
            },
        };
        const lanesOf = () => chatCapacity([], NOW).providers.find((entry) => entry.provider === `codex`)?.rows[0]?.lanes ?? [];

        translatorAccounts.value = { ...NO_ROUTED, codex: [free(1, 100), free(2, 100), plus] };
        expect(lanesOf().map((lane) => [lane.id, lane.percent, lane.depth])).toEqual([
            [`plan:7d`, 27, 0],
            [`plan:5h`, 26, 1],
        ]);

        // A Free account with room keeps its month, drawn beside the Plus's week rather than holding it.
        translatorAccounts.value = { ...NO_ROUTED, codex: [free(1, 40), free(2, 100), plus] };
        expect(lanesOf().map((lane) => [lane.id, lane.percent, lane.depth])).toEqual([
            [`plan:1mo`, 70, 0],
            [`plan:7d`, 27, 0],
            [`plan:5h`, 26, 1],
        ]);
    });

    // 2026-12-24: the owner's rail. Google's free accounts meter Gemini by the week, the paid one by five hours, and four of
    // the spent ones still held a refusal of an early-access model no allowance covers. It read "wk · Gemini 0%", then Claude's
    // two windows, then "5h · Gemini 100%", then "Paper Volcano 0%".
    it(`draws what the accounts with room carry, each family together, and never the spent plans' windows or a refused model`, () => {
        const spentWeek = (index: number, over: Partial<AccountUsage> = {}): TranslatorAccount => ({
            name: `gemini-${index}`,
            label: `free${index}@gmail.com`,
            usage: {
                measuredAt: NOW - 60_000,
                unavailableModels: { models: [`claude`, `gpt`] },
                groups: allowanceGroups([{ group: GEMINI, label: `Gemini Models · Weekly Limit Remaining`, periodSeconds: WEEK, utilization: 100, resetsAt: after(30_000) }]),
                ...over,
            },
        });
        const paid = (gemini: number): TranslatorAccount => ({
            name: `gemini-paid`,
            label: `paid@gmail.com`,
            usage: {
                measuredAt: NOW - 60_000,
                unavailableModels: `none`,
                groups: allowanceGroups([
                    { group: THIRD_PARTY, periodSeconds: WEEK, utilization: 0 },
                    { group: THIRD_PARTY, periodSeconds: 5 * HOUR, utilization: 0 },
                    { group: GEMINI, periodSeconds: 5 * HOUR, utilization: gemini, resetsAt: after(17_000) },
                ]),
            },
        });
        const volcano = (account: string): ProviderRefusal => ({
            at: NOW - 86_400_000,
            kind: `limit`,
            message: `You have exhausted your capacity on this model.`,
            account,
            model: `paper-volcano-eap`,
            resetsAt: after(80_000),
        });
        providerRefusals.value = { gemini: [volcano(`gemini-1`), volcano(`gemini-2`), volcano(`gemini-paid`)] };
        const drawn = () => {
            const entry = chatCapacity([], NOW).providers.find(({ provider }) => provider === `gemini`);
            return entry?.rows[0]?.lanes.map((lane) => [lane.id, lane.percent, lane.depth]);
        };

        translatorAccounts.value = { ...NO_ROUTED, gemini: [spentWeek(1), spentWeek(2), paid(6)] };
        expect(drawn()).toEqual([
            [`gemini:5h`, 6, 0],
            [`3p:7d`, 0, 0],
            [`3p:5h`, 0, 1],
        ]);
        expect(chatCapacity([], NOW).providers[0]).toMatchObject({ ready: 1, total: 3 });

        // A reading that names a model no window covers leaves its account's verdict unknown, not its Gemini week open.
        translatorAccounts.value = { ...NO_ROUTED, gemini: [spentWeek(1, { uncovered: [`paper-volcano-eap`] }), spentWeek(2), paid(6)] };
        expect(drawn()?.map(([id]) => id)).toEqual([`gemini:5h`, `3p:7d`, `3p:5h`]);

        // With no Gemini left anywhere, the family says when the account that still serves gets it back.
        translatorAccounts.value = { ...NO_ROUTED, gemini: [spentWeek(1), spentWeek(2), paid(100)] };
        expect(drawn()?.[0]).toEqual([`gemini:5h`, 100, 0]);

        // A free account whose week has room is drawn beside the paid one's five hours, in one family.
        translatorAccounts.value = { ...NO_ROUTED, gemini: [spentWeek(1, { groups: allowanceGroups([{ group: GEMINI, periodSeconds: WEEK, utilization: 50 }]) }), spentWeek(2), paid(6)] };
        expect(drawn()).toEqual([
            [`gemini:7d`, 75, 0],
            [`gemini:5h`, 6, 0],
            [`3p:7d`, 0, 0],
            [`3p:5h`, 0, 1],
        ]);
    });

    it(`counts a session inside a spent week as spent, since no turn can use what it has left`, () => {
        const plus = (index: number, week: number, session: number): TranslatorAccount => ({
            name: `codex-${index}`,
            label: `plus${index}@example.com`,
            usage: {
                measuredAt: NOW - 60_000,
                groups: allowanceGroups([
                    { group: PLAN, periodSeconds: WEEK, utilization: week, resetsAt: after(400_000) },
                    { group: PLAN, periodSeconds: 5 * HOUR, utilization: session, resetsAt: after(1_000) },
                ]),
            },
        });
        translatorAccounts.value = { ...NO_ROUTED, codex: [plus(1, 100, 0), plus(2, 50, 80)] };
        const lanes = chatCapacity([], NOW).providers[0]?.rows[0]?.lanes ?? [];
        expect(lanes.map((lane) => [lane.id, lane.percent, lane.resetsAt])).toEqual([
            [`plan:7d`, 75, after(400_000)],
            [`plan:5h`, 90, after(1_000)],
        ]);
    });

    it(`draws a refused model's own pool only where the account publishes no allowance`, () => {
        const refusedId = `refused:claude-opus-4-6-thinking`;
        const opusGroup: GroupSpec = { id: refusedId, label: `Claude Opus 4.6 Thinking`, gates: { models: [`claude-opus-4-6-thinking`] } };
        const refused: MeterSpec = { group: opusGroup, id: refusedId, label: `Claude Opus 4.6 Thinking`, utilization: 100, resetsAt: after(450_000) };
        const lanesOf = (...meters: readonly MeterSpec[]) => {
            const reading: AccountUsage = { measuredAt: NOW - 60_000, uncovered: [`gemini-unmeasured`], groups: allowanceGroups([...meters, refused]) };
            translatorAccounts.value = { ...NO_ROUTED, gemini: [{ name: `gemini-1`, label: `one@gmail.com`, usage: reading }] };
            const capacity = chatCapacity([], NOW, { provider: `gemini`, account: undefined });
            return capacity.providers[0]?.rows[0]?.lanes.map((lane) => lane.id);
        };
        const gemini: MeterSpec = { group: GEMINI, label: `Gemini models`, utilization: 10, periodSeconds: WEEK, resetsAt: after(500_000) };
        const thirdParty = (utilization: number): MeterSpec => ({ group: THIRD_PARTY, utilization, periodSeconds: WEEK, resetsAt: after(400_000) });

        expect(lanesOf(gemini, thirdParty(100))).toEqual([`gemini:7d`, `3p:7d`]);
        expect(lanesOf(gemini, thirdParty(30))).toEqual([`gemini:7d`, `3p:7d`]);

        // Devin and Cursor publish nothing, so a refused model is all there is to say about one of their accounts.
        providerAccounts.value = {
            devin: [{ id: `d`, label: `devin@example.com`, connectedAt: 0, usage: { measuredAt: NOW - 60_000, groups: allowanceGroups([refused]), uncovered: [`swe-2`] } }],
        };
        translatorAccounts.value = NO_ROUTED;
        expect(chatCapacity([], NOW, { provider: `devin`, account: `d` }).out.map((entry) => [entry.provider, entry.reopensAt])).toEqual([[`devin`, after(450_000)]]);
    });

    it(`leaves a credential that needs a person and an account with no reading out of the pool's figure`, () => {
        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [
                google(1, 40),
                google(2, 0),
                { name: `gemini-3`, label: `unread@gmail.com` },
                { ...google(4, 100), cooling: { reason: NO_PROJECT } },
            ],
        };

        const [entry] = chatCapacity([], NOW).providers;
        expect(entry?.rows[0]?.percent).toBe(20);
    });

    it(`shows only Gemini for a Google account with disabled Claude models and an old Claude cooldown`, () => {
        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [{
                name: `free`,
                label: `free@example.com`,
                usage: {
                    measuredAt: NOW - 60_000,
                    unavailableModels: { models: [`claude`, `gpt`] },
                    groups: allowanceGroups([{ group: GEMINI, periodSeconds: WEEK, utilization: 28, resetsAt: after(20_000) }]),
                },
                cooldowns: [{ model: `claude-opus-5-5`, until: after(300_000) }],
            }],
        };
        expect(chatCapacity([], NOW, { provider: `gemini`, account: `free` }).providers[0]?.rows[0]?.lanes.map((lane) => lane.id)).toEqual([
            `gemini:7d`,
        ]);
    });

    it(`caps a choosable list at three rows and counts the rest`, () => {
        providerAccounts.value = {
            claude: [1, 2, 3, 4, 5].map((index) => claude({ id: `a${index}`, label: `a${index}@example.com`, usage: usage(index * 5) })),
        };
        const [entry] = chatCapacity([], NOW).providers;
        expect(entry?.rows.map((row) => row.label)).toEqual([`a1@example.com`, `a2@example.com`, `a3@example.com`]);
        expect(entry?.hidden).toBe(2);
    });

    it(`marks the row the chat beside it runs on, and draws it even where the cap would have counted it`, () => {
        providerAccounts.value = {
            claude: [1, 2, 3, 4, 5].map((index) => claude({ id: `a${index}`, label: `a${index}@example.com`, usage: usage(index * 5) })),
        };
        const [entry] = chatCapacity([], NOW, { provider: `claude`, account: `a5` }).providers;
        expect(entry?.rows.map((row) => [row.label, row.mine])).toEqual([
            [`a1@example.com`, false],
            [`a2@example.com`, false],
            [`a5@example.com`, true],
        ]);
        expect([entry?.hidden, entry?.mine]).toEqual([2, true]);
    });

    it(`marks only the provider while the chat is on Auto`, () => {
        providerAccounts.value = {
            claude: [claude({ id: `a`, label: `a@example.com`, usage: usage(20) }), claude({ id: `b`, label: `b@example.com`, usage: usage(100) })],
        };
        const auto = chatCapacity([], NOW, { provider: `claude`, account: undefined }).providers[0];
        expect([auto?.mine, auto?.rows.some((row) => row.mine)]).toEqual([true, false]);
        expect(chatCapacity([], NOW, { provider: `codex`, account: `a` }).providers[0]?.mine).toBe(false);
    });

    // Left out for having no room, the chat's own account was nowhere in the column, and another row wore its mark (2026-12-24).
    it(`draws and marks the account the chat is on after it is spent, under the ones with room and counted as none of them`, () => {
        providerAccounts.value = {
            claude: [
                claude({ id: `own`, label: `own@example.com`, usage: usage(100) }),
                ...[1, 2, 3, 4].map((index) => claude({ id: `a${index}`, label: `a${index}@example.com`, usage: usage(index * 5) })),
            ],
        };
        const [entry] = chatCapacity([], NOW, { provider: `claude`, account: `own` }).providers;
        expect(entry?.rows.map((row) => [row.label, row.mine, row.serves])).toEqual([
            [`a1@example.com`, false, true],
            [`a2@example.com`, false, true],
            [`own@example.com`, true, false],
        ]);
        expect(entry?.rows.at(-1)?.lanes.map((lane) => lane.spent)).toEqual([true]);
        expect([entry?.ready, entry?.hidden, entry?.mine]).toEqual([4, 2, true]);
        // Beside any other chat it is a spent account like the rest, which this column does not draw.
        expect(chatCapacity([], NOW, { provider: `claude`, account: `a1` }).providers[0]?.rows.map((row) => row.label)).not.toContain(`own@example.com`);
    });

    it(`says what the chat's own account is missing where a person has to act on it, rather than its last figure`, () => {
        providerAccounts.value = {
            claude: [
                claude({ id: `a`, label: `a@example.com`, usage: usage(20) }),
                claude({ id: `b`, label: `b@example.com`, usage: usage(30), needsReauth: true }),
            ],
        };
        const own = chatCapacity([], NOW, { provider: `claude`, account: `b` }).providers[0]?.rows.at(-1);
        expect([own?.label, own?.mine, own?.lanes]).toEqual([`b@example.com`, true, []]);
        expect(own?.note).toBe(accountFixLabel(`reconnect`));
    });

    // A subscription's turn names no account, so what it runs on is the pool, which is one row.
    it(`marks the row of the subscription the chat's turns are spread over, and names no account to pick on it`, () => {
        providerAccounts.value = { claude: [claude({ id: `a`, usage: usage(20) })] };
        translatorAccounts.value = { ...NO_ROUTED, gemini: [google(1, 10), google(2, 30)] };
        const rows = chatCapacity([], NOW, { provider: `gemini`, account: undefined }).providers.flatMap((entry) =>
            entry.rows.map((row) => [entry.provider, row.account, row.mine]),
        );
        expect(rows).toEqual(expect.arrayContaining([[`gemini`, undefined, true], [`claude`, `a`, false]]));
        expect(rows).toHaveLength(2);
    });

    it(`marks a spent provider the chat is on, since that line is why its next turn waits`, () => {
        providerAccounts.value = { claude: [claude({ id: `a`, usage: usage(100) })] };
        expect(chatCapacity([], NOW, { provider: `claude`, account: `a` }).out.map((entry) => entry.mine)).toEqual([true]);
        expect(chatCapacity([], NOW).out.map((entry) => entry.mine)).toEqual([false]);
    });

    it(`leaves a lone account's row unnamed and lets its lanes carry the pools`, () => {
        providerAccounts.value = { claude: [claude({ id: `a`, label: `only@example.com`, usage: usage(30) })] };
        const [row] = chatCapacity([], NOW).providers[0]?.rows ?? [];
        expect(row).toMatchObject({ label: undefined });
        expect(row?.lanes.map((lane) => [lane.short, lane.percent])).toEqual([[`wk`, 30]]);
    });
});

// A subscription's 5-hour session and week run out and reset separately, so one percentage cannot represent both.
describe(`the allowances behind one account`, () => {
    const pools = (...specs: readonly (Omit<MeterSpec, `group`> & { readonly group?: GroupSpec })[]): AccountUsage => ({
        measuredAt: NOW - 60_000,
        groups: allowanceGroups(specs.map((spec) => ({ resetsAt: after(3_600), ...spec, group: spec.group ?? PLAN }))),
    });

    it(`draws a lane per allowance, longest window first, and names each by its length`, () => {
        providerAccounts.value = {
            claude: [claude({ id: `a`, usage: pools({ periodSeconds: WEEK, utilization: 87 }, { periodSeconds: 5 * HOUR, utilization: 12 }) })],
        };

        const [row] = chatCapacity([], NOW).providers[0]?.rows ?? [];
        expect(row?.percent).toBe(87);
        expect(row?.lanes.map((lane) => [lane.short, lane.percent])).toEqual([
            [`wk`, 87],
            [`5h`, 12],
        ]);
    });

    it(`says what a scoped pool is scoped to, and leaves an all-models pool to its period alone`, () => {
        providerAccounts.value = {
            claude: [
                claude({
                    id: `a`,
                    usage: pools(
                        { periodSeconds: WEEK, utilization: 12 },
                        { periodSeconds: WEEK, utilization: 84, gates: { models: [`opus`] } },
                        { periodSeconds: WEEK, label: `Fable`, utilization: 30, gates: { models: [`Fable`] } },
                    ),
                }),
            ],
        };

        const [row] = chatCapacity([], NOW).providers[0]?.rows ?? [];
        expect(row?.lanes.map((lane) => [lane.short, lane.scope, lane.depth])).toEqual([
            [`wk`, undefined, 0],
            [`wk`, `Opus`, 1],
            [`wk`, `Fable`, 1],
        ]);
    });

    // Labels are translated while group/window names and stated lengths are data: Polish must nest and scope identically.
    it(`reads each pool's period and scope the same in another language`, async () => {
        providerAccounts.value = {
            claude: [
                claude({
                    id: `a`,
                    usage: pools(
                        { periodSeconds: WEEK, utilization: 12 },
                        { periodSeconds: WEEK, utilization: 84, gates: { models: [`opus`] } },
                        { periodSeconds: WEEK, label: `Fable`, utilization: 30, gates: { models: [`Fable`] } },
                    ),
                }),
            ],
        };
        await setLocale(`pl`);
        try {
            const [row] = chatCapacity([], NOW).providers[0]?.rows ?? [];
            expect(row?.lanes.map((lane) => [lane.short, lane.scope, lane.depth])).toEqual([
                [`wk`, undefined, 0],
                [`wk`, `Opus`, 1],
                [`wk`, `Fable`, 1],
            ]);
        } finally {
            await setLocale(`en`);
        }
    });

    it(`leaves out a model's own pool with nothing spent, beside a pool that gates every model`, () => {
        providerAccounts.value = {
            claude: [
                claude({
                    id: `a`,
                    usage: pools(
                        { periodSeconds: WEEK, utilization: 12 },
                        { periodSeconds: WEEK, utilization: 0.4, gates: { models: [`opus`] } },
                        { periodSeconds: WEEK, label: `Fable`, utilization: 0, gates: { models: [`Fable`] } },
                        { periodSeconds: WEEK, label: `Sonnet`, utilization: 1, gates: { models: [`Sonnet`] } },
                    ),
                }),
            ],
        };

        const [row] = chatCapacity([], NOW).providers[0]?.rows ?? [];
        expect(row?.lanes.map((lane) => [lane.short, lane.scope])).toEqual([
            [`wk`, undefined],
            [`wk`, `Sonnet`],
        ]);
    });

    it(`keeps every untouched model pool when no pool gates every model`, () => {
        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [
                {
                    name: `gemini-1`,
                    label: `google`,
                    usage: pools(
                        { group: GEMINI, periodSeconds: WEEK, label: `Weekly · Gemini models`, utilization: 0 },
                        { group: THIRD_PARTY, periodSeconds: WEEK, label: `Weekly · Claude and GPT models`, utilization: 0 },
                    ),
                },
            ],
        };

        const [row] = chatCapacity([], NOW).providers[0]?.rows ?? [];
        expect(row?.lanes).toHaveLength(2);
    });

    it(`draws no lane for a pool that cannot gate a turn`, () => {
        const cowork: GroupSpec = { id: `surface:cowork`, label: `Cowork`, gates: `none` };
        providerAccounts.value = {
            claude: [
                claude({
                    id: `a`,
                    usage: pools({ periodSeconds: 5 * HOUR, utilization: 20 }, { group: cowork, periodSeconds: WEEK, label: `Cowork`, utilization: 99 }),
                }),
            ],
        };

        const [row] = chatCapacity([], NOW).providers[0]?.rows ?? [];
        expect(row?.lanes.map((lane) => lane.label)).toEqual([`5-hour session`]);
    });

    it(`nests multi-level stated periods by within`, () => {
        translatorAccounts.value = {
            ...NO_ROUTED,
            kimi: [
                {
                    name: `kimi-1`,
                    label: `kimi`,
                    usage: pools(
                        { periodSeconds: WEEK, utilization: 40 },
                        { periodSeconds: 12 * HOUR, label: `12-hour window`, utilization: 55 },
                        { periodSeconds: 5 * HOUR, utilization: 5 },
                    ),
                },
            ],
        };

        const [row] = chatCapacity([], NOW).providers[0]?.rows ?? [];
        expect(row?.lanes.map((lane) => [lane.short, lane.depth])).toEqual([
            [`wk`, 0],
            [`12h`, 1],
            [`5h`, 2],
        ]);
    });

    it(`renders unknown-length windows without a fake period token and keeps sibling families nested within themselves`, () => {
        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [
                {
                    name: `gemini-1`,
                    label: `one@gmail.com`,
                    usage: pools(
                        { group: THIRD_PARTY, periodSeconds: WEEK, utilization: 20 },
                        { group: THIRD_PARTY, periodSeconds: 5 * HOUR, utilization: 40 },
                        { group: GEMINI, utilization: 10 },
                    ),
                },
            ],
        };

        const [row] = chatCapacity([], NOW).providers[0]?.rows ?? [];
        expect(row?.lanes.map((lane) => [lane.id, lane.short, lane.scope, lane.depth, lane.within, lane.pace])).toEqual([
            [`gemini`, `Gemini models`, undefined, 0, undefined, undefined],
            [`3p:7d`, `wk`, `Claude and GPT`, 0, undefined, expect.anything()],
            [`3p:5h`, `5h`, undefined, 1, `Weekly · Claude and GPT models`, expect.anything()],
        ]);
    });
});

describe(`the order the providers are read in`, () => {
    it(`puts the roomiest provider first, and a provider with no reading behind every provider that has one`, () => {
        providerAccounts.value = { claude: [claude({ id: `a`, label: `claude`, usage: usage(70) })] };
        translatorAccounts.value = {
            ...NO_ROUTED,
            gemini: [google(1, 12)],
            // Grok publishes no usage data: unmeasurable, not the same as roomy.
            grok: [{ name: `grok-1`, label: `grok@example.com` }],
        };
        expect(chatCapacity([], NOW).providers.map((entry) => entry.provider)).toEqual([`gemini`, `claude`, `grok`]);
    });
});

// The rail claims width only once every open pane already has its full reading measure; thresholds are asserted by
// value at the boundary.
describe(`when there is room for the rail`, () => {
    const LIST_RAIL = 320;
    // One pane's comfort width plus both rails: the narrowest panel with anything to spare.
    const FITS = PANE_COMFORT_PX + LIST_RAIL + CAPACITY_RAIL_PX;

    it(`yields the column only once no pane pays for it`, () => {
        expect(railFitsBeside(FITS, LIST_RAIL, 1)).toBe(true);
        expect(railFitsBeside(FITS - 1, LIST_RAIL, 1)).toBe(false);
    });

    it(`measures against the chat list's current width, not its default`, () => {
        expect(railFitsBeside(FITS, LIST_RAIL + 1, 1)).toBe(false);
    });

    it(`asks for the comfort width once per pane`, () => {
        expect(railFitsBeside(FITS + PANE_COMFORT_PX, LIST_RAIL, 2)).toBe(true);
        expect(railFitsBeside(FITS + PANE_COMFORT_PX - 1, LIST_RAIL, 2)).toBe(false);
    });

    it(`draws nothing before the panel has been measured`, () => {
        expect(railFitsBeside(0, LIST_RAIL, 1)).toBe(false);
    });

    // hasCapacity() gates the width reserved for the rail before layout runs, so it must count routed connections (e.g.
    // Gemini) too, not only OAuth accounts.
    it(`knows an empty fleet from one whose connections are all routed`, () => {
        expect(hasCapacity()).toBe(false);

        translatorAccounts.value = { ...NO_ROUTED, gemini: [google(1, 4)] };
        expect(hasCapacity()).toBe(true);

        translatorAccounts.value = NO_ROUTED;
        providerAccounts.value = { claude: [claude({ id: `a`, label: `one@example.com`, usage: usage(41) })] };
        expect(hasCapacity()).toBe(true);
    });
});
