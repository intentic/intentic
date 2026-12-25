import type { AccountUsage, ProviderRefusal, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import {
    allowanceGroups,
    GOOGLE_GEMINI_GROUP,
    GOOGLE_THIRD_PARTY_GROUP,
    type GroupSpec,
    PLAN_GROUP,
    type ServiceFacts,
    serviceState,
    windowsOf,
} from "@intentic/sandbox-contract/models/plan-pools";
import { providerAccounts, providerRefusals, translatorAccounts, usageByAccount } from "../providerAccounts";
import { usageDetail } from "./usageNotes";
import {
    accountFacts,
    accountState,
    formatAge,
    formatRemaining,
    formatReset,
    formatResetSoonOrAt,
    formatWait,
    headroomFigure,
    isStale,
    liveUsage,
    meterFill,
    meterTrack,
    modelAllowance,
    modelCapacity,
    planHeadroom,
    type PlanLimitBand,
    planLimitBand,
    planLimitGroups,
    type PlanLimitPool,
    type PlanLimitRow,
    planLimitRows,
    planLimitSummary,
    refusalFor,
    usageStatusFor,
    usageWindowLabel,
    walkPools,
} from "./usageStatus";

const HOUR = 3_600;
const WEEK = 7 * 86_400;
const PLAN: GroupSpec = { id: PLAN_GROUP, gates: `all` };
const THIRD_PARTY: GroupSpec = { id: GOOGLE_THIRD_PARTY_GROUP, label: `Claude and GPT models`, gates: { models: [`claude`, `gpt`] } };
const GEMINI: GroupSpec = { id: GOOGLE_GEMINI_GROUP, label: `Gemini models`, gates: { models: [`gemini`] } };
// Readings and refusals judged at the real clock are laid a minute before it: a reading measured near epoch 0 has lapsed.
const T = Date.now() - 60_000;

type Allowance = Parameters<typeof allowanceGroups>[0][number];
const reading = (allowances: readonly Allowance[], over: Partial<AccountUsage> = {}): AccountUsage => ({ groups: allowanceGroups(allowances), measuredAt: T, ...over });
const week = (utilization: number, over: Partial<Allowance> = {}): Allowance => ({ group: PLAN, periodSeconds: WEEK, utilization, ...over });
const session = (utilization: number, over: Partial<Allowance> = {}): Allowance => ({ group: PLAN, periodSeconds: 5 * HOUR, utilization, ...over });
const percentsOf = (usage: AccountUsage | undefined): (number | undefined)[] => windowsOf(usage).map((entry) => entry.utilization);
const account = (over: Partial<OauthAccount> = {}): OauthAccount => ({ id: `claude-1`, label: `Claude`, connectedAt: 0, ...over });
const noRouted = { codex: [], grok: [], kimi: [], gemini: [] };

afterEach(() => {
    providerRefusals.value = {};
    providerAccounts.value = { ...providerAccounts.value, claude: [] };
    translatorAccounts.value = noRouted;
    usageByAccount.value = {};
});

// Folding two pools under one name is the bug: a week's figure then reads as the session's.
it.each<[string, Partial<UsageWindow>, GroupSpec | undefined, string]>([
    [`a session`, { periodSeconds: 5 * HOUR }, PLAN, `5-hour session`],
    [`a whole week`, {}, PLAN, `Weekly · all models`],
    [`a week of one model, from its gates`, { gates: { models: [`opus`] } }, PLAN, `Weekly · Opus`],
    [`a week the provider named`, { label: `Fable`, gates: { models: [`Fable`] } }, PLAN, `Weekly · Fable`],
    [`a label that already states its period`, { label: `Gemini Pro · 5-hour`, periodSeconds: 5 * HOUR, gates: GEMINI.gates }, GEMINI, `Gemini Pro · 5-hour`],
    [`a family's session`, { periodSeconds: 5 * HOUR, gates: THIRD_PARTY.gates }, THIRD_PARTY, `5-hour · Claude and GPT models`],
    [`a family of no stated length`, { periodSeconds: undefined, gates: GEMINI.gates }, GEMINI, `Gemini models`],
    [`nothing known but its id`, { id: `thirty_day_experimental`, periodSeconds: undefined }, undefined, `thirty_day_experimental`],
])(`usageWindowLabel names %s`, (_what, over, group, label) => {
    expect(usageWindowLabel({ id: `plan:7d`, periodSeconds: WEEK, utilization: 1, gates: `all`, ...over }, group)).toBe(label);
});

describe(`formatAge`, () => {
    const now = 1_000_000_000_000;
    it.each([
        [30_000, `now`],
        [59_000, `now`],
        [15 * 60_000, `15m ago`],
        [119 * 60_000, `1h ago`],
        [2 * 86_400_000, `2d ago`],
    ])(`never overstates how fresh a reading is: %d ms old`, (age, said) => {
        expect(formatAge(now - age, now)).toBe(said);
    });
});

// A monthly pool's reset printed as "Tue 11:59" reads as two days out when it is a month.
describe(`formatReset`, () => {
    const now = Date.UTC(2026, 8, 20, 12, 0, 0);

    it(`names the weekday for a reset inside the coming week`, () => {
        const printed = formatReset((now + 2 * 86_400_000) / 1000, now);
        expect(printed).toMatch(/^[A-Za-z]{3}\s/u);
        expect(printed).not.toMatch(/\d+,/u);
    });

    it(`names the date once the reset is past the coming week, so a monthly pool stops reading as two days away`, () => {
        const at = now + 30 * 86_400_000;
        // Read off the instant in the runner's own zone: it is "Oct 20" in Europe and "Oct 21" at UTC+14.
        const expected = new Intl.DateTimeFormat(`en`, { month: `short`, day: `numeric` }).format(at);
        expect(formatReset(at / 1000, now)).toContain(`${expected},`);
    });
});

it(`states a wait in the unit a reader needs no arithmetic for, and never counts below zero`, () => {
    const now = 1_000_000_000;
    const waits = [32, 300, 244 * 60, 270 * 60, 20 * HOUR, 7 * 24 * HOUR, -60].map((seconds) => formatWait(now / 1000 + seconds, now));
    expect(waits).toEqual([`about 30s`, `about 5 min`, `about 4h`, `about 4.5h`, `about 20h`, `about 7 days`, `about 5s`]);
});

it(`says a reset as a wait inside the coming day, a day and time past it, and nothing once it is behind`, () => {
    const now = new Date(2026, 11, 24, 12, 0).getTime();
    const at = (hours: number): number => now / 1000 + hours * HOUR;
    expect([0.5, 1.5, 72, -1].map((hours) => formatResetSoonOrAt(at(hours), now))).toEqual([`in 30m`, `in 1h 30m`, formatReset(at(72), now), undefined]);
});

// An old reading is a ceiling on what is left, except of a spent pool; a last fraction never rounds to nothing.
it.each([
    [0, false, `100% left`],
    [42.4, false, `58% left`],
    [98, true, `≤2% left`],
    [99.9999, false, `<1% left`],
    [99.9999, true, `<1% left`],
    [100, true, `0% left`],
    [104, false, `0% left`],
])(`says %d%% used (stale: %p) as %s`, (percent, stale, said) => {
    expect(formatRemaining(percent, stale)).toBe(said);
});

it(`draws a nearly spent pool as a sliver on a plain track, and only a spent one as empty and tinted`, () => {
    expect([28, 99, 99.9999, 100].map((percent) => meterFill(percent))).toEqual([72, 2, 2, 0]);
    expect(meterTrack(99.9999)).not.toBe(meterTrack(100));
});

describe(`planHeadroom`, () => {
    it(`is nothing for an account nobody has measured, and 0% used for one whose windows have all reset`, () => {
        expect(planHeadroom(undefined)).toBeUndefined();
        expect(planHeadroom(reading([]))).toMatchObject({ percent: 0, binding: undefined });
    });

    it(`is the fullest pool, or the fullest the model asked about spends: a spent Opus slice is not Haiku's ceiling`, () => {
        const usage = reading([session(12), week(30), week(100, { label: `Opus`, gates: { models: [`Opus`] } })]);
        expect(planHeadroom(reading([session(12), week(91)]))?.binding?.id).toBe(`plan:7d`);
        expect(planHeadroom(usage, { id: `claude-haiku-4-5` })?.binding?.id).toBe(`plan:7d`);
        expect(planHeadroom(usage, { id: `claude-opus-4-6` })?.binding?.id).toBe(`plan:7d:opus`);
    });

    // The owner, 2026-12-24: the card listed `tab_flash_lite_preview, ic-2ba83c5286/…`, models nobody had asked about.
    it(`names a model no limit covers only where it is the one asked about, and gives it no figure`, () => {
        const usage = reading([week(58, { group: GEMINI })], { measuredAt: Date.now(), uncovered: [`tab_flash_lite_preview`] });
        const asked = planHeadroom(usage, { id: `claude-opus-4-6` })!;
        expect([asked.unmetered, headroomFigure(asked)]).toEqual([`Claude Opus 4.6`, `–`]);
        const covered = planHeadroom(usage, { id: `gemini-3.1-pro` })!;
        expect([covered.unmetered, headroomFigure(covered)]).toEqual([undefined, `42%`]);
        expect(usageDetail(covered)).not.toContain(`tab_flash`);
    });
});

// The one place a screen reader hears what the meters show.
it(`reads out every pool with its reset, one whose window closed since as reset then, and an old reading as a ceiling`, () => {
    const resetsAt = 1_700_000_000;
    const measuredAt = Date.now() - 8 * HOUR * 1000;
    const usage = reading([session(0, { lapsedAt: resetsAt }), week(40, { resetsAt: resetsAt + 86_400 })], { measuredAt });
    expect([isStale(usage), isStale({ ...usage, measuredAt: Date.now() })]).toEqual([true, false]);
    const said = usageDetail(planHeadroom(usage)!);
    expect(said).toContain(`≤60% left (resets ${formatReset(resetsAt + 86_400)})`);
    expect(said).toContain(`(reset ${formatReset(resetsAt)}, not re-read since)`);
    expect(said).toContain(formatAge(measuredAt));
});

describe(`modelAllowance`, () => {
    const scoped = (...names: readonly string[]): AccountUsage => reading([session(1), ...names.map((name) => week(2, { label: name, gates: { models: [name] } }))]);
    const opus = { id: `claude-opus-4-6`, label: `Claude Opus 4.6` };

    it.each([
        [`the plan's own pool for the model`, scoped(`Opus`, `Sonnet`), `Opus`],
        [`the more specific of two`, scoped(`Opus`, `Claude Opus`), `Claude Opus`],
        [`nothing where two are equally specific`, scoped(`Opus`, `Claude`), undefined],
        [`nothing where only other models are metered apart`, scoped(`Sonnet`), undefined],
        [`nothing where the plan meters no model apart`, reading([session(10), week(20)]), undefined],
        [`the family pool gating it`, reading([week(73, { group: THIRD_PARTY, label: `Claude and GPT · Weekly` })]), `Claude and GPT · Weekly`],
    ])(`is %s`, (_what, usage, name) => {
        expect(modelAllowance(usage, opus)?.name).toBe(name);
    });
});

describe(`the reading an account is drawn from`, () => {
    it(`is the shared map's under the provider's own key, else the one its row arrived with`, () => {
        const attached = reading([week(10)], { measuredAt: T + 500 });
        usageByAccount.value = { "gemini:g-1": reading([week(20)], { measuredAt: T + 900 }) };
        expect(liveUsage(`gemini`, `g-1`, attached)?.measuredAt).toBe(T + 900);
        expect(liveUsage(`kimi`, `g-1`, attached)).toBe(attached);
        expect(liveUsage(`kimi`, `g-1`)).toBeUndefined();
    });

    it(`is found by account id alone, native or routed, and never under another provider`, () => {
        providerAccounts.value = { ...providerAccounts.value, claude: [account({ usage: reading([week(10)]) })] };
        translatorAccounts.value = { ...noRouted, gemini: [{ name: `g-1`, label: `Google`, usage: reading([week(10)], { measuredAt: T + 7 }) }] };
        expect(usageStatusFor(`claude`, `claude-1`)?.measuredAt).toBe(T);
        expect(usageStatusFor(`gemini`, `g-1`)?.measuredAt).toBe(T + 7);
        expect(usageStatusFor(`kimi`, `claude-1`)).toBeUndefined();
    });

    const refusedAt = (over: Partial<ProviderRefusal> = {}): ProviderRefusal => ({ at: T + 1_000, kind: `limit`, message: `weekly limit reached`, account: `claude-1`, ...over });

    // The pool that refused is the one whose polled reading freezes short of 100%.
    it(`has the pool that refused full, on the account it named alone, until a reading since finds room`, () => {
        providerRefusals.value = { claude: [refusedAt()] };
        const before = reading([session(40), week(99.2)], { measuredAt: T + 500 });
        expect(percentsOf(liveUsage(`claude`, `claude-1`, before))).toEqual([100, 40]);
        expect(liveUsage(`claude`, `claude-2`, before)).toBe(before);
        expect(liveUsage(`kimi`, `claude-1`, before)).toBe(before);
        const since = reading([session(40), week(99.2)], { measuredAt: T + 2_000 });
        expect(liveUsage(`claude`, `claude-1`, since)).toBe(since);
    });

    it(`says nothing of a pool where the refusal was a credential's`, () => {
        providerRefusals.value = { claude: [refusedAt({ kind: `auth`, message: `401` })] };
        const before = reading([week(99.2)], { measuredAt: T + 500 });
        expect(liveUsage(`claude`, `claude-1`, before)).toBe(before);
    });

    // One connection reading room answered a nameless refusal for all of them, so a refused model read 0% while every
    // turn on it was refused (2026-11-08).
    it(`has a refusal that named nobody answered on each connection by that connection's own reading`, () => {
        const refused = reading([session(93), week(79)], { measuredAt: T + 500 });
        const spare = reading([week(20)], { measuredAt: T + 2_000 });
        translatorAccounts.value = {
            ...noRouted,
            kimi: [
                { name: `kimi-1`, label: `Kimi Code session`, usage: refused },
                { name: `kimi-2`, label: `Kimi spare`, usage: spare },
            ],
        };
        providerRefusals.value = { kimi: [refusedAt({ account: undefined })] };
        expect(percentsOf(liveUsage(`kimi`, `kimi-1`, refused))).toEqual([79, 100]);
        expect(percentsOf(liveUsage(`kimi`, `kimi-2`, spare))).toEqual([20]);
    });
});

it(`shows a refusal only beside the models its pool gates`, () => {
    const usage = reading([week(0, { group: GEMINI }), week(0, { group: THIRD_PARTY })], { measuredAt: T - 1_000 });
    translatorAccounts.value = { ...noRouted, gemini: [{ name: `g-1`, label: `Google`, usage }] };
    const resetsAt = Math.floor(T / 1000) + 5 * HOUR;
    providerRefusals.value = { gemini: [{ at: T, kind: `limit`, account: `g-1`, model: `claude-opus-5-5-high`, resetsAt, message: `limit reached` }] };
    const standing = (model?: string): boolean | undefined => refusalFor(`gemini`, T + 5_000, model === undefined ? undefined : { id: model })?.current;
    expect([standing(`gemini-4-neon`), standing(`claude-sonnet-5-5-high`), standing()]).toEqual([undefined, true, true]);
});

describe(`planLimitRows`, () => {
    it(`lists native and routed accounts alike, tightest first, the unmeasured last with which kind of nothing each is`, () => {
        const rows = planLimitRows(
            {
                claude: [account({ id: `idle`, label: `Plenty left`, usage: reading([week(4)]) }), account({ id: `busy`, label: `Nearly spent`, usage: reading([week(98)]) })],
                cursor: [account({ id: `default`, label: `Cursor` })],
            },
            { ...noRouted, gemini: [{ name: `antigravity-1`, label: `Google`, usage: reading([week(42)]) }], kimi: [{ name: `default`, label: `Kimi Code` }] },
        );
        expect(rows.map((row) => [row.id, row.percent, row.readable])).toEqual([
            [`claude:busy`, 98, true],
            [`gemini:antigravity-1`, 42, true],
            [`claude:idle`, 4, true],
            [`cursor:default`, undefined, false],
            [`kimi:default`, undefined, true],
        ]);
    });

    // 2026-11-21: the rows read one judgement of the provider (capacity/providerJudgement.ts), which must give every row
    // what judging it alone did.
    it(`gives every stored account the verdict and reading it would get judged alone`, () => {
        const filled = (utilization: number, measuredAt: number): AccountUsage => reading([week(utilization, { resetsAt: 9_000 })], { measuredAt });
        const stored = [
            account({ id: `full`, usage: filled(100, 900) }),
            account({ id: `roomy`, usage: filled(30, 900) }),
            account({ id: `answered`, usage: filled(20, 1_500) }),
            account({ id: `revoked`, usage: filled(10, 900), needsReauth: true }),
        ];
        providerAccounts.value = { ...providerAccounts.value, claude: stored };
        usageByAccount.value = { "claude:roomy": filled(55, 1_200) };
        providerRefusals.value = {
            claude: [
                { at: 1_000, kind: `limit`, message: `weekly limit`, account: `full` },
                { at: 1_100, kind: `limit`, message: `limit`, resetsAt: 8_000 },
            ],
        };
        const rows = planLimitRows(providerAccounts.value, noRouted, 1_000_000);
        const drawn = stored.map((own) => rows.find((row) => row.account === own.id)).map((row) => [row?.state, row?.percent, row?.measuredAt]);
        const alone = stored.map((own) => {
            const judged = liveUsage(`claude`, own.id, own.usage, undefined, 1_000_000);
            return [accountState(`claude`, accountFacts(own), undefined, 1_000_000), planHeadroom(judged)?.percent, judged?.measuredAt];
        });
        expect(drawn).toEqual(alone);
        expect(new Set(rows.map((row) => row.state.kind))).toEqual(new Set([`spent`, `ready`, `blocked`]));
    });

    // 2026-12-18: two Devin refusals from two days back dated Usage left "1d ago" through every press.
    it(`dates a row by its last reading, never by the refusal laid on an account with none`, () => {
        providerRefusals.value = { claude: [{ at: T, kind: `limit`, message: `limit reached`, account: `claude-1`, model: `claude-opus-5-5` }] };
        const [row] = planLimitRows({ claude: [account()] }, noRouted, T + 60_000);
        expect([row?.pools.map((pool) => pool.percent), row?.measuredAt]).toEqual([[100], undefined]);
    });
});

// The contract's rule (plan-pools.test.ts) over the facts this window holds: what is pinned is that they all reach it.
describe(`accountState`, () => {
    const facts = (over: Partial<ServiceFacts> = {}): ServiceFacts => ({ account: `claude-1`, ...over });

    it(`judges on a reading that landed after the list, and calls an unmeasured account unknown`, () => {
        expect(accountState(`claude`, facts())).toEqual({ kind: `unknown` });
        const reopensAt = Math.floor(T / 1000) + 9_000;
        usageByAccount.value = { "claude:claude-1": reading([week(100, { resetsAt: reopensAt })], { measuredAt: T + 900 }) };
        expect(accountState(`claude`, facts({ usage: reading([week(4)]) }))).toEqual({ kind: `spent`, reopensAt });
    });

    // 2026-10-10: an account refused at a rounded 100 was spent to the daemon and "ready, 0 room" here, because this
    // window held only the provider's last refusal and another account's had replaced it.
    it(`holds an account spent by its own refusal on file, whatever another account was refused since`, () => {
        const atLine = reading([week(100, { rounded: true, resetsAt: 9_000 })], { measuredAt: 900 });
        providerAccounts.value = { ...providerAccounts.value, claude: [account({ usage: atLine }), account({ id: `claude-2`, usage: reading([week(4)], { measuredAt: 900 }) })] };
        providerRefusals.value = {
            claude: [
                { at: 1_000, kind: `limit`, message: `weekly limit`, account: `claude-1` },
                { at: 2_000, kind: `auth`, message: `token revoked`, account: `claude-2` },
            ],
        };
        expect(accountState(`claude`, facts({ usage: atLine }), undefined, 1_000_000)).toEqual({ kind: `spent`, reopensAt: 9_000 });
        usageByAccount.value = { "claude:claude-1": reading([week(40, { rounded: true })], { measuredAt: 1_500 }) };
        expect(accountState(`claude`, facts({ usage: atLine }), undefined, 1_000_000)).toEqual({ kind: `ready`, room: 60 });
    });

    // 2026-10-20: this window re-judged the pinned pool by its own reset and drew "spent · 19:55" beside a picker saying
    // "Back at 15:53".
    it(`reopens a refused account when the provider said to try again, on the row, the pin and the picker alike`, () => {
        const until = Math.ceil(Date.now() / 1000) + 3_600;
        const usage = reading([week(0, { resetsAt: until + 86_400 }), session(0, { resetsAt: until + 60 })], { measuredAt: 2_000 });
        translatorAccounts.value = { ...noRouted, codex: [{ name: `team.json`, label: `team`, usage }] };
        providerRefusals.value = { codex: [{ at: 1_000, kind: `limit`, message: `try again at 1:53 PM`, model: `gpt-6.1-sol`, resetsAt: until }] };
        expect(accountState(`codex`, facts({ account: `team.json`, usage }))).toEqual({ kind: `spent`, reopensAt: until });
        expect(windowsOf(liveUsage(`codex`, `team.json`, usage)).map((entry) => [entry.utilization, entry.resetsAt])).toEqual([
            [0, until + 86_400],
            [100, until],
        ]);
        expect(modelCapacity(`codex`, { id: `gpt-6.1-sol` })).toMatchObject({ kind: `spent`, reopensAt: until });
    });
});

const poolOf = (over: Partial<PlanLimitPool> = {}): PlanLimitPool => ({
    id: `plan:7d`,
    group: `plan`,
    depth: 0,
    capped: false,
    label: `Weekly`,
    percent: 0,
    resetsAt: 5_000,
    gates: `all`,
    ...over,
});

describe(`plan-limit aggregates`, () => {
    // A row as planLimitRows builds it, its verdict judged by the contract's rule from its facts at instant 0.
    const row = (id: string, percent: number | undefined, over: Partial<PlanLimitRow> = {}, marks: Partial<ServiceFacts> = {}): PlanLimitRow => {
        const facts: ServiceFacts = { account: id, usage: percent === undefined ? undefined : reading([week(percent, { resetsAt: 5_000 })], { measuredAt: 0 }), ...marks };
        const pools = percent === undefined ? [] : [poolOf({ percent })];
        return {
            id,
            provider: `claude`,
            account: id,
            label: id,
            identity: undefined,
            unread: undefined,
            percent,
            pools,
            binding: pools[0],
            measuredAt: facts.usage?.measuredAt,
            stale: false,
            readable: true,
            routed: false,
            state: serviceState(facts, [], undefined, 0),
            facts,
            ...over,
        };
    };
    const seatRefusal = `Your organization has disabled Claude Code`;

    it.each<[string, PlanLimitRow, PlanLimitBand]>([
        [`a spent pool`, row(`a`, 100), `spent`],
        [`one short of it`, row(`a`, 99), `tight`],
        [`where tight starts`, row(`a`, 75), `tight`],
        [`below it`, row(`a`, 74), `room`],
        [`no reading yet`, row(`a`, undefined), `unread`],
        [`a plan that publishes none`, row(`a`, undefined, { readable: false }), `none`],
        [`a lost seat whose meters read fine`, row(`a`, 20, {}, { seatRefusal }), `blocked`],
        [`a bench that lifts by itself`, row(`a`, undefined, {}, { cooling: { until: 9_000, reason: `quota` } }), `spent`],
        [`a bench for good`, row(`a`, undefined, {}, { cooling: { reason: `no project` } }), `blocked`],
    ])(`bands %s`, (_what, account_, band) => {
        expect(planLimitBand(account_)).toBe(band);
    });

    it(`asks a person only about what will not reopen by itself, grouped by who can fix it`, () => {
        const summary = planLimitSummary([
            row(`spent`, 100),
            row(`fine`, 10),
            row(`seatless`, 20, {}, { seatRefusal }),
            row(`both`, 100, {}, { needsReauth: true, seatRefusal }),
            row(`noProject`, undefined, {}, { cooling: { reason: `no Antigravity project` } }),
            row(`cooling`, undefined, {}, { cooling: { until: 9_000, reason: `quota reached` } }),
        ]);
        expect(summary.attention.map((group) => [group.fix, group.rows.map((held) => held.id), group.reasons])).toEqual([
            [`reconnect`, [`both`, `noProject`], [`sign-in expired`, `no Antigravity project`]],
            [`admin`, [`seatless`], [seatRefusal]],
        ]);
        expect(summary.counts).toEqual({ blocked: 3, spent: 2, tight: 0, room: 1, unread: 0, none: 0 });
    });

    it(`names the soonest reset still ahead, never one already behind`, () => {
        const past = row(`past`, 30, { pools: [poolOf({ resetsAt: 1_000 })] });
        const ahead = row(`ahead`, 40, { pools: [poolOf({ resetsAt: 9_000 })] });
        expect([planLimitSummary([past, ahead], 5_000_000).nextResetAt, planLimitSummary([past], 5_000_000).nextResetAt]).toEqual([9_000, undefined]);
    });

    it(`puts the most constrained provider first, one with no figure last, each with its own newest refusal`, () => {
        const refusals: Record<string, ProviderRefusal[]> = {
            kimi: [
                { at: 500, kind: `auth`, message: `older` },
                { at: 1_000, kind: `limit`, message: `newest`, account: `k` },
            ],
        };
        const groups = planLimitGroups([row(`g`, 20, { provider: `gemini` }), row(`k`, undefined, { provider: `kimi` }), row(`c`, 95)], refusals, 5_000);
        expect(groups.map((group) => [group.provider, group.refusal?.detail, group.refusedRow?.id])).toEqual([
            [`claude`, undefined, undefined],
            [`gemini`, undefined, undefined],
            [`kimi`, `newest`, `k`],
        ]);
    });

    // A stored refusal can outlive its own truth for a week, so once answered its words stop reading as the news.
    it.each<[string, ProviderRefusal["kind"], number, string, boolean]>([
        [`stands while nothing has been read since`, `limit`, 500, `a`, true],
        [`is history once a reading since finds room`, `limit`, 2_000, `a`, false],
        [`stands for a lost seat whatever the pools read since`, `entitlement`, 2_000, `a`, true],
        [`is history once the account it named is disconnected`, `auth`, 500, `gone`, false],
    ])(`a refusal %s`, (_what, kind, measuredAt, named, current) => {
        const held = row(`a`, 3, {}, { usage: reading([week(3)], { measuredAt }) });
        const note = planLimitGroups([held], { claude: [{ at: 1_000, kind, message: `provider's words`, account: named }] }, 5_000)[0]?.refusal;
        expect([note?.current, note?.line.includes(`provider's words`), note?.detail]).toEqual([current, current, `provider's words`]);
    });
});

it(`places each pool under the allowance it spends into, capped by a proven spent one above it and by nothing beside it`, () => {
    const placements = (pools: readonly PlanLimitPool[]) => walkPools(pools, (pool) => pool).map(({ item, depth, parent, capped }) => [item.id, depth, parent?.id, capped]);
    const flash = { gates: { models: [`Flash`] } };
    const pools = (week_: Partial<PlanLimitPool>): PlanLimitPool[] => [
        poolOf({ id: `plan:24h:flash`, within: `plan:7d:flash`, ...flash }),
        poolOf({ id: `plan:7d`, ...week_ }),
        poolOf({ id: `plan:7d:flash`, within: `plan:7d`, percent: 10, ...flash }),
        poolOf({ id: `gemini:7d`, group: `gemini`, percent: 20 }),
    ];
    expect(placements(pools({ percent: 100 }))).toEqual([
        [`plan:7d`, 0, undefined, false],
        [`plan:7d:flash`, 1, `plan:7d`, true],
        [`plan:24h:flash`, 2, `plan:7d:flash`, true],
        [`gemini:7d`, 0, undefined, false],
    ]);
    // A provider that reads in whole percents does not prove a 100 spent.
    expect(placements(pools({ percent: 100, rounded: true })).map((placed) => placed[3])).toEqual([false, false, false, false]);
});
