import type {
    AccountFix,
    AccountState,
    AccountUsage,
    ProviderRefusal,
    TranslatorAccounts,
    UsageUnread,
    UsageWindow,
    WindowGates,
} from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import {
    bindingWindow,
    type FleetCapacity,
    fleetOf,
    judgedReading,
    type ModelRef,
    newestRefusal,
    refusalsForModel,
    refusalVerdict,
    scopedWindow,
    type ServiceFacts,
    serviceStates,
    SPENT_UTILIZATION,
    standingOver,
    usageAt,
    windowPeriod,
    type WindowPeriod,
} from "@intentic/sandbox-contract/models/plan-pools";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { reportsPlanLimits } from "@intentic/sandbox-contract/models/agent-catalog";
import { formatWhen, timeAgo } from "@intentic/ui/format";
import { sandboxNow } from "../agent-status/sandboxClock";
import { t } from "@intentic/ui/i18n";
import { type AccountFacts, accountFacts, factsOf, freshest, providerFacts, refusalsOf, routedAccountFacts, withRow } from "./capacity/doorFacts";
import { heldAlike, type ProviderJudgement, judgementsAt } from "./capacity/providerJudgement";
import { verdictNow } from "./capacity/verdictClock";

// Where the door's facts come from (a held capacity, else the stores), served from here too, so a surface reads one door.
export { type AccountFacts, accountFacts, routedAccountFacts };
export { capacityOf, degradedOf, flappingOf, refusalsOf } from "./capacity/doorFacts";

/** Every refusal on file for each provider among `rows`, as the door holds them: what a group's refusal note is read from. */
export const refusalsAmong = (rows: readonly { readonly provider: AgentProvider }[]): Readonly<Record<string, readonly ProviderRefusal[]>> =>
    Object.fromEntries([...new Set(rows.map((row) => row.provider))].map((provider) => [provider, refusalsOf(provider)]));

/** Whether a verdict lets a turn go to the account: room, or nothing measured or refused. */
export const servesTurn = (state: AccountState | undefined): boolean => state?.kind === `ready` || state?.kind === `unknown`;

// Re-exported so callers get the contract's binding-pool rule from this module too.
export { bindingWindow };

// One label per pool kind; provider's own name wins when given, since these are separate allowances.
// Built when read, so a switched language reaches it.
const windowNames = (): Record<string, string> => ({
    five_hour: t(`chat.usageStatus.fiveHourSession`),
    seven_day: t(`chat.usageStatus.weeklyAllModels`),
    seven_day_opus: t(`chat.usageStatus.weeklyScoped`, { label: `Opus` }),
    seven_day_sonnet: t(`chat.usageStatus.weeklyScoped`, { label: `Sonnet` }),
    seven_day_oauth_apps: t(`chat.usageStatus.weeklyThirdParty`),
    seven_day_overage_included: t(`chat.usageStatus.weeklyOverage`),
    overage: t(`chat.usageStatus.overageCredits`),
});

// Model/surface-scoped pools are weekly slices; labeled "Weekly · X" rather than a bare name.
const SCOPED_KINDS = [`model:`, `surface:`];
export const usageWindowLabel = (window: UsageWindow): string =>
    window.label !== undefined
        ? SCOPED_KINDS.some((prefix) => window.kind.startsWith(prefix))
            ? t(`chat.usageStatus.weeklyScoped`, { label: window.label })
            : window.label
        : (windowNames()[window.kind] ?? window.kind);

// List account ceilings outermost-first (monthly, weekly, five-hour), then model slices and unknown pools.
// A spent outer allowance must precede a replenishing short window so a partly full bar cannot imply spare capacity.
const WINDOW_ORDER = [`monthly`, `seven_day`, `five_hour`, `seven_day_opus`, `seven_day_sonnet`, `seven_day_oauth_apps`];
export const orderedWindows = (usage: AccountUsage): UsageWindow[] =>
    usage.windows.toSorted((left, right) => {
        const rank = (window: UsageWindow): number => {
            const index = WINDOW_ORDER.indexOf(window.kind);
            return index === -1 ? WINDOW_ORDER.length : index;
        };
        return rank(left) - rank(right) || usageWindowLabel(left).localeCompare(usageWindowLabel(right));
    });

// The one-number summary for a chip or picker row: the model's pool when the surface names one, else the
// account's tightest. Undefined when unmeasured or every window has reset.
export const usagePercent = (usage: AccountUsage | undefined, model?: ModelRef): number | undefined => {
    const window = bindingWindow(usage, model);
    return window?.utilization;
};

// Severity shared by every surface that draws a percentage, so it means the same thing everywhere. Danger is the
// contract's one spent line (SPENT_UTILIZATION), the same the daemon's pickers use; warning is only a tint on the way.
// The healthy tone is success green, the start of the drain ramp (meterTint), never the brand accent.
export const usageTone = (percent: number): string =>
    percent >= SPENT_UTILIZATION ? `text-danger` : percent >= TIGHT_PERCENT ? `text-warning` : `text-success`;

// Past this a pool is drawn as tight; never a verdict, which is the contract's alone.
const TIGHT_PERCENT = 75;

// An account's reading as any surface should draw it: freshest data, with every refusal still standing over it laid on
// (judgedReading), the contract's one rule, which the daemon's verdict reads too: a standing refusal reads its pool full
// until the provider's own "try again at", and never a different allowance than the one that actually refused. `model`
// picks which pool a refusal naming none pins. The reading is taken as it stands now (usageAt), as the rule takes it: a
// window past its reset draws lapsed, never at the figure it was last read at.
export const liveUsage = (provider: AgentProvider, account: string, attached?: AccountUsage, model?: ModelRef, now: number = verdictNow()): AccountUsage | undefined => {
    const at = sandboxNow(now);
    const usage = usageAt(freshest(provider, account, attached), at);
    const standing = standingOver(withRow(providerFacts(provider), account, { usage }), refusalsOf(provider), at);
    return judgedReading(usage, standing(account), model);
};

// Same as liveUsage, for a caller holding only an account id (composer chip, picker rows, a refused-turn
// sentence) rather than a row.
export const usageStatusFor = (provider: AgentProvider, account: string | undefined, model?: ModelRef): AccountUsage | undefined =>
    account === undefined ? undefined : liveUsage(provider, account, undefined, model);

export interface PlanLimitPool {
    readonly kind: string;
    readonly label: string;
    // The provider's own name, untranslated (UsageWindow.label): what poolPeriod and poolScope read, since their period
    // words are English and the translated label ("Tygodniowo · Fable") would read as no period at all.
    readonly name?: string | undefined;
    // How long its window runs, where the provider's answer said (UsageWindow.periodSeconds); else read off its words.
    readonly periodSeconds?: number | undefined;
    // Unrounded: any utilization below the spent line still has room.
    readonly percent: number;
    readonly resetsAt: number | undefined;
    // Which models this pool gates; a percentage alone can't say whether it blocks anything you run.
    readonly gates: WindowGates;
    // Read in whole percents (UsageWindow.rounded): at 100 it is at the line, not proven spent.
    readonly rounded?: boolean | undefined;
    // When the window it was last read in closed (UsageWindow.lapsedAt): `percent` is then the floor, not a reading.
    readonly lapsedAt?: number | undefined;
    // When the provider stopped reporting it (UsageWindow.missingSince): `percent` is the last figure it gave.
    readonly missingSince?: number | undefined;
}

// One reading as its pools: named, worst-first, at the provider's precision — the shared basis for every plan-limit display
// (meters, ring hover, screen reader).
const usagePools = (usage: AccountUsage): readonly PlanLimitPool[] =>
    orderedWindows(usage).map((window) => ({
        kind: window.kind,
        label: usageWindowLabel(window),
        name: window.label,
        periodSeconds: window.periodSeconds,
        percent: window.utilization,
        resetsAt: window.resetsAt,
        gates: window.gates,
        rounded: window.rounded,
        lapsedAt: window.lapsedAt,
        missingSince: window.missingSince,
    }));

// Short label for a pool's window length (e.g. "5h", "wk"), so a narrow rail can show both allowances instead
// of a bare percent. The rule lives in the contract (windowPeriod), since the daemon retires a reading with no
// published reset by the same window length this column names it by.
export type PoolPeriod = WindowPeriod;

/** Window length behind a pool, and the short token a narrow column names it by. A model's or surface's own pool is a
 * weekly slice (usageWindowLabel names it so), though neither its key nor its name says so. */
export const poolPeriod = (pool: Pick<PlanLimitPool, `kind` | `name` | `periodSeconds`>): PoolPeriod | undefined =>
    windowPeriod({ kind: pool.kind, label: pool.name, periodSeconds: pool.periodSeconds }) ??
    (SCOPED_KINDS.some((prefix) => pool.kind.startsWith(prefix)) ? { seconds: 7 * 86_400, short: `wk` } : undefined);

// Words that name only the period, not scope; used to strip them so poolScope can find a pool's actual name.
const PERIOD_WORDS = new Set([
    `hour`,
    `hours`,
    `day`,
    `days`,
    `week`,
    `weeks`,
    `weekly`,
    `month`,
    `months`,
    `monthly`,
    `daily`,
    `session`,
    `window`,
    `windows`,
    `limit`,
    `limits`,
    `quota`,
    `usage`,
    `five`,
    `seven`,
    `twelve`,
]);

const isPeriodOnly = (part: string): boolean => {
    const words = part
        .toLowerCase()
        .split(/[^a-z0-9]+/u)
        .filter(Boolean);
    return words.length > 0 && words.every((word) => PERIOD_WORDS.has(word) || /^\d+$/u.test(word));
};

// Read off the provider's own name; with none, off our own label, which reads "<period> · <scope>" in every language
// (windowNames), so the scope is what follows the period.
export const poolScope = (pool: Pick<PlanLimitPool, `label` | `name` | `gates`>): string | undefined => {
    if (pool.gates === `all` || pool.gates === `none`) {
        return undefined;
    }
    const parts = (pool.name ?? pool.label)
        .split(`·`)
        .map((part) => part.trim())
        .filter((part) => part !== ``);
    const named = pool.name === undefined ? parts.slice(1).join(` · `) || undefined : parts.find((part) => !isPeriodOnly(part));
    return (named ?? pool.gates.models.join(`, `)).replace(/\s+models?$/iu, ``);
};

// Whether every turn that spends `inner` also spends `outer`: `outer` gates at least the same models and runs on a
// clock at least as long. On equal clocks, only an all-models pool holds a scoped slice ("Weekly · Opus" sits inside
// "Weekly · all models"), so two pools of the same shape never contain each other.
const containsPool = (outer: Pick<PlanLimitPool, `kind` | `name` | `gates`>, inner: Pick<PlanLimitPool, `kind` | `name` | `gates`>): boolean => {
    if (outer.gates === `none` || inner.gates === `none` || outer.kind === inner.kind) {
        return false;
    }
    const [outerPeriod, innerPeriod] = [poolPeriod(outer), poolPeriod(inner)];
    if (outerPeriod === undefined || innerPeriod === undefined || outerPeriod.seconds < innerPeriod.seconds) {
        return false;
    }
    if (outerPeriod.seconds === innerPeriod.seconds) {
        return outer.gates === `all` && inner.gates !== `all`;
    }
    if (outer.gates === `all`) {
        return true;
    }
    const outerModels = new Set(outer.gates.models.map((name) => name.toLowerCase()));
    return inner.gates !== `all` && inner.gates.models.every((name) => outerModels.has(name.toLowerCase()));
};

/** A pool placed in the tree of allowances it spends into: the 5-hour session sits inside the week. */
export interface NestedPool<T> {
    readonly item: T;
    // 0 for an outermost allowance, 1 for one inside it, and so on.
    readonly depth: number;
    // The allowance holding this one, when there is one.
    readonly parent: T | undefined;
    // Set when a pool holding this one is spent: then this one's room can't be used until that one reopens.
    readonly capped: boolean;
}

// Orders pools as a tree, each under the tightest-fitting pool that contains it (the shortest clock that still holds
// it), parents before their children, and otherwise in the order given. Callers pass their own row type and how to
// read it as a pool, so one rule nests the rail's lanes and the Usage tab's meters alike. `shares` narrows which pools
// may hold which, for a row standing for several accounts: one account's month holds nothing another account spends.
export const nestPools = <T>(
    items: readonly T[],
    poolOf: (item: T) => PlanLimitPool,
    shares: (outer: T, inner: T) => boolean = () => true,
): readonly NestedPool<T>[] => {
    const parentOf = new Map<T, T>();
    for (const item of items) {
        const pool = poolOf(item);
        // Containment is a strict order, so the holder that holds no other holder is the nearest one.
        const holders = items.filter((other) => containsPool(poolOf(other), pool) && shares(other, item));
        const holder = holders.find((other) => !holders.some((inner) => containsPool(poolOf(other), poolOf(inner))));
        if (holder !== undefined) {
            parentOf.set(item, holder);
        }
    }
    const placed: NestedPool<T>[] = [];
    const place = (item: T, depth: number, capped: boolean): void => {
        placed.push({ item, depth, parent: parentOf.get(item), capped });
        // Only a pool proven empty caps what it holds; one read at 100 in whole percents may still be serving.
        const pool = poolOf(item);
        const spent = capped || (pool.percent >= SPENT_UTILIZATION && pool.rounded !== true);
        for (const child of items.filter((other) => parentOf.get(other) === item)) {
            place(child, depth + 1, spent);
        }
    };
    for (const root of items.filter((item) => !parentOf.has(item))) {
        place(root, 0, false);
    }
    return placed;
};

// Which pool a model draws on: one pool per model when a plan meters them separately (plan-pools.ts decides which).

// One model's own pool, as much as the plan publishes: its figures plus the plan's name for it (e.g. "Opus"),
// for building a sentence about it.
export interface ModelAllowance {
    readonly name: string;
    readonly percent: number;
    readonly resetsAt: number | undefined;
}

// The model's own pool, or undefined when the plan doesn't meter it separately, or nothing has been read yet.
// An ambiguous match answers nothing too — no sentence beats a wrong one.
export const modelAllowance = (usage: AccountUsage | undefined, model: ModelRef): ModelAllowance | undefined => {
    const pool = scopedWindow(usage, model);
    if (pool === undefined) {
        return undefined;
    }
    // Plan's own pool name when given, else the kind with its scope prefix stripped.
    return { name: pool.label ?? pool.kind.replace(/^model:/u, ``), percent: pool.utilization, resetsAt: pool.resetsAt };
};

// Binding pool, matched by kind among the projected pools, so a headline number and its named pool
// never disagree.
const bindingPool = (usage: AccountUsage, pools: readonly PlanLimitPool[], model: ModelRef | undefined): PlanLimitPool | undefined => {
    const window = bindingWindow(usage, model);
    return window === undefined ? undefined : pools.find((pool) => pool.kind === window.kind);
};

export interface PlanHeadroom {
    // The binding pool's figure: what the ring draws and its tone is based on.
    readonly percent: number;
    readonly tone: string;
    readonly stale: boolean;
    readonly measuredAt: number;
    // Set while re-reading this account keeps failing: `measuredAt` then stops moving until someone acts or it clears.
    readonly unread: UsageUnread | undefined;
    readonly pools: readonly PlanLimitPool[];
    // Pool `percent` came from; undefined only when every pool has reset (measured, nothing left to name).
    readonly binding: PlanLimitPool | undefined;
    // Models this account serves that no pool covers (AccountUsage.uncovered): their room is unknown.
    readonly uncovered: readonly string[];
    // The model a turn was answered on after this reading said it was spent (AccountUsage.contradicted).
    readonly contradicted: string | undefined;
}

// An account's headroom, projected once: the ring's number and tone, plus the per-pool breakdown for the card
// behind it. Undefined only with no reading at all; a reset account still reads 0%, unlike usagePercent's undefined.
export const planHeadroom = (usage: AccountUsage | undefined, model?: ModelRef): PlanHeadroom | undefined => {
    if (usage === undefined) {
        return undefined;
    }
    const pools = usagePools(usage);
    const binding = bindingPool(usage, pools, model);
    const percent = binding?.percent ?? 0;
    return {
        percent,
        tone: usageTone(percent),
        stale: isStale(usage),
        measuredAt: usage.measuredAt,
        unread: usage.unread,
        pools,
        binding,
        uncovered: usage.uncovered ?? [],
        contradicted: usage.contradicted?.model,
    };
};

// Epoch-seconds reset instant as a short local label: a weekday + time inside the coming week ("Mon 15:20"), the date
// beyond it ("Oct 20, 11:59"), since a monthly pool's weekday reads as two days away. No ticking relative clock.
export const formatReset = (epochSeconds: number, now: number = Date.now()): string => formatWhen(epochSeconds * 1000, now);

// Relative wait, where a wall-clock time forces arithmetic a reader shouldn't need. Deliberately coarse ("about"), not
// a live countdown — polling has its own jitter. Carries units all the way up: a wait stated in minutes stops being
// readable somewhere around the hour ("about 244 min" is four hours nobody should have to divide), and a spent weekly
// allowance is days out, not minutes.
export const formatWait = (epochSeconds: number, now: number = Date.now()): string => {
    const seconds = Math.max(0, Math.round((epochSeconds * 1000 - now) / 1000));
    if (seconds < 90) {
        return t(`chat.usageStatus.aboutSeconds`, { count: Math.max(5, Math.round(seconds / 5) * 5) });
    }
    const minutes = Math.round(seconds / 60);
    if (minutes < 90) {
        return t(`chat.usageStatus.aboutMinutes`, { count: minutes });
    }
    const hours = seconds / 3_600;
    // One decimal under ten hours, so 4h and 4.5h are different sentences; whole hours past that, where the half no
    // longer changes what anyone does.
    if (hours < 36) {
        return t(`chat.usageStatus.aboutHours`, { count: hours < 10 ? Math.round(hours * 2) / 2 : Math.round(hours) });
    }
    return t(`chat.usageStatus.aboutDays`, { count: Math.round(hours / 24) });
};

// Age of a reading in the kit's day-based words, not an absolute date, so staleness reads the same at any
// distance. Taken at a turn's end, and utilization only climbs, so the number is a floor.
export const formatAge = (measuredAt: number, now: number = Date.now()): string => timeAgo(measuredAt, { now, days: true });

// The age a header may print over a set of readings: the oldest one a re-read can still move. A reading whose re-read
// keeps failing is left out whatever stopped it (UsageUnread), since its age only grows and would date every fresh
// reading beside it; the caller names those instead (unreadGroups). One rule for every header, keyed on the fact that
// the read failed rather than on a list of known reasons, so a provider's next new way to refuse a read cannot pin it.
// When nothing can move, the oldest there is: every number is stuck, and the header must say how old they are.
export const oldestMovableReading = (
    readings: readonly { readonly measuredAt: number | undefined; readonly unread: UsageUnread | undefined }[],
): number | undefined => {
    const taken = readings.flatMap((reading) => (reading.measuredAt === undefined ? [] : [reading]));
    const movable = taken.filter((reading) => reading.unread === undefined);
    const ages = (movable.length > 0 ? movable : taken).flatMap((reading) => (reading.measuredAt === undefined ? [] : [reading.measuredAt]));
    return ages.length === 0 ? undefined : Math.min(...ages);
};

// Past this, a reading is a floor: other clients spend the same account-wide pools unseen.
const STALE_AFTER_MS = 10 * 60_000;
export const isStale = (usage: AccountUsage, now: number = Date.now()): boolean => now - usage.measuredAt > STALE_AFTER_MS;

// An allowance is drawn as what is LEFT, a gauge that drains as turns spend it: the question every one of these surfaces
// answers is "can I keep working here", and a remaining figure answers it without subtracting. Readings stay the
// providers' utilization underneath (sorting, tone, the spent line); only what a reader sees is turned around.
export const remainingPercent = (percent: number): number => Math.min(100, Math.max(0, 100 - percent));

// A stale reading's use is a floor (other devices spend the same pools unseen), so what it leaves is a ceiling: `≤`.
// Never marks a spent pool, which has nowhere lower to fall. The bare figure is for a column whose header already says
// "Left"; everywhere else the word rides with the number, since a bare percentage of an allowance reads either way.
export const remainingFigure = (percent: number, stale: boolean): string => {
    const left = remainingPercent(percent);
    // A positive remainder never rounds to zero; `<1%` is already a ceiling when the reading is stale.
    if (left > 0 && left < 1) {
        return `<1%`;
    }
    return `${stale && left > 0 ? `≤` : ``}${Math.round(left)}%`;
};
export const formatRemaining = (percent: number, stale: boolean): string => t(`chat.usageStatus.percentLeft`, { percent: remainingFigure(percent, stale) });

// A meter's fill: what is left, with a sliver kept for a pool on its last percent so it still reads as "a little",
// not "none". A spent pool draws no fill at all; its track takes the danger tint instead (meterTrack), since an empty
// neutral track is what a missing reading looks like.
export const meterFill = (percent: number, sliver = 2): number => (percent >= SPENT_UTILIZATION ? 0 : Math.max(remainingPercent(percent), sliver));
// allow(tones): a spent pool's meter track, like Meter.vue's, apart from the neutral one beside it, which a tint's /10 would match.
export const meterTrack = (percent: number): string => (percent >= SPENT_UTILIZATION ? `bg-danger/25` : `bg-content/10`);

// A draining meter changes colour as it empties, the way a battery does: green while there is plenty, turning through
// amber to the danger red a spent pool wears, so "full" and "nearly out" are seen before they are read. It holds green
// down to half, since plenty is not news and a ramp over the whole range would give every bar its own in-between hue;
// below that it moves, reaching amber at a fifth left and red only at the very end, so tight and spent never share a
// colour. The stops are the status roles, not the brand accent, which in some looks already sits between them.
// Returned as the element's `color`, so the figure and the fill (ui-meter-fill paints from currentColor) change
// together. Colour only reinforces: length and figure carry the reading, since the ramp is lost on a red-weak reader.
const GREEN_DOWN_TO = 50;
const AMBER_AT = 20;
const mixed = (toward: string, from: string, share: number): string =>
    `color-mix(in oklch, var(--color-${toward}) ${Math.round(100 * share)}%, var(--color-${from}))`;
export const meterTint = (percent: number): { color?: string } => {
    const left = remainingPercent(percent);
    if (left >= GREEN_DOWN_TO) {
        return {};
    }
    return {
        color:
            left >= AMBER_AT
                ? mixed(`warning`, `success`, (GREEN_DOWN_TO - left) / (GREEN_DOWN_TO - AMBER_AT))
                : mixed(`danger`, `warning`, (AMBER_AT - left) / AMBER_AT),
    };
};

// Every connection this sandbox holds — a provider's own account and a routed subscription alike — as one row
// shape, shared with the Agent tab's rings. An account with no reading is still a row, distinct from one with room.

export interface PlanLimitRow {
    // Unique across providers; a routed account's own id is only unique within its provider.
    readonly id: string;
    readonly provider: AgentProvider;
    // Daemon's own key for this account (id or auth-file name); what a refusal names to identify it.
    readonly account: string;
    readonly label: string;
    // Who this signs in as, when the (renameable) label doesn't already say it.
    readonly identity: string | undefined;
    // Undefined ⇒ no reading at all; `readable` then says whether one is even obtainable.
    readonly percent: number | undefined;
    readonly pools: readonly PlanLimitPool[];
    // Pool the percent came from, the one gating this account's next turn; carried, not re-derived.
    readonly binding: PlanLimitPool | undefined;
    readonly measuredAt: number | undefined;
    // Re-reading this account keeps failing, and why; `measuredAt` is then the last read that succeeded.
    readonly unread: UsageUnread | undefined;
    readonly stale: boolean;
    readonly readable: boolean;
    // Pickable by name (native) or balanced automatically (routed); provider alone can't tell — Grok is both.
    readonly routed: boolean;
    // Whether it can serve a turn (accountState): every band, group, count and fix on a headroom surface reads this.
    readonly state: AccountState;
    // What the verdict was judged from, as the wire carried it with the freshest reading: what a refusal is read against.
    readonly facts: ServiceFacts;
}

/**
 * Whether an account can serve a turn, by the contract's one rule (serviceStates) over everything the daemon judges by:
 * the provider's accounts, their readings and every refusal on file, as its held capacity carries them, else as the
 * stores hold them (doorFacts.ts). Where the capacity lists the account, its facts win over the row the caller hands in;
 * the row speaks only for an account no capacity has judged yet. Nothing here keeps or trusts a verdict the daemon
 * computed earlier: the same facts and the same rule give the same answer at the instant asked. A question about one
 * model asks about the pools it spends. `now` is this browser's clock, by default the verdict clock (verdictClock.ts), so
 * a computed asking here is asked again when the clock alone would move the answer; the rule is asked at the sandbox's
 * reading of it (sandboxNow), since every instant it weighs (a reset, a refusal, a bench) is the sandbox's.
 */
export const accountState = (provider: AgentProvider, facts: AccountFacts, model?: ModelRef, now: number = verdictNow()): AccountState => {
    const judged = withRow(providerFacts(provider), facts.account, factsOf(provider, facts));
    return serviceStates(judged, refusalsOf(provider), model, sandboxNow(now)).get(facts.account) ?? { kind: `unknown` };
};

/**
 * What a provider's accounts can serve of one model together (fleetCapacity), or of anything with no model named, the
 * answer the daemon's spawn listing, role ladder and Auto offer read: a picker row is drawn spent exactly when a subagent
 * asking for it would be refused, and a job's button names the rung its run opens on (roleModel.ts).
 */
// `usable` narrows the accounts asked to the ones a turn may run on (aiReach.ts), as the daemon narrows a person's turn,
// after judging them all: which plans include the model is read across the whole provider (plan-pools.ts serviceStates).
export const modelCapacity = (provider: AgentProvider, model: ModelRef | undefined, now = verdictNow(), usable = (_account: string) => true): FleetCapacity =>
    fleetOf(providerFacts(provider).filter((facts) => usable(facts.account)), serviceStates(providerFacts(provider), refusalsOf(provider), model, sandboxNow(now)));

// Common shape a row is built from: the daemon's facts, its label/identity. Named fields, not positionals — label and
// identity are both strings and easy to swap by accident.
interface PlanLimitSource {
    readonly facts: AccountFacts;
    readonly label: string;
    readonly identity: string | undefined;
    readonly routed: boolean;
}

const planLimitRow = (provider: AgentProvider, source: PlanLimitSource, now: number, judgement: ProviderJudgement): PlanLimitRow => {
    const { account } = source.facts;
    const facts = factsOf(provider, source.facts);
    // Read off the provider's one judgement where it holds the account as this row does (providerJudgement.ts).
    const shared = heldAlike(judgement, facts);
    // The pools are drawn at the instant the row's verdict is judged at, never one a moment apart.
    const usage = shared
        ? judgedReading(usageAt(facts.usage, sandboxNow(now)), judgement.standing(account))
        : liveUsage(provider, account, source.facts.usage, undefined, now);
    const pools = usage === undefined ? [] : usagePools(usage);
    const binding = usage === undefined ? undefined : bindingPool(usage, pools, undefined);
    return {
        id: `${provider}:${account}`,
        provider,
        account,
        label: source.label,
        identity: source.identity,
        percent: binding?.percent,
        pools,
        binding,
        measuredAt: usage?.measuredAt,
        unread: usage?.unread,
        stale: usage !== undefined && isStale(usage),
        readable: reportsPlanLimits(provider),
        routed: source.routed,
        state: shared ? (judgement.states.get(account) ?? { kind: `unknown` }) : accountState(provider, source.facts, undefined, now),
        facts,
    };
};

// Measured rows first, tightest on top — the account about to gate a turn should be visible without scrolling.
// Unmeasured rows sink; unknown isn't headroom.
export const planLimitRows = (
    native: Record<string, readonly OauthAccount[]>,
    routed: TranslatorAccounts,
    now: number = verdictNow(),
): PlanLimitRow[] => {
    // Native and routed accounts of one provider are one list to the rule, so they share its one judgement.
    const judgementOf = judgementsAt(now);
    return [
        ...Object.entries(native).flatMap(([provider, accounts]) =>
            accounts.map((account) =>
                planLimitRow(
                    provider,
                    {
                        facts: accountFacts(account),
                        label: account.label,
                        // Omitted when it would just repeat the label (already the account's email).
                        identity: account.email === account.label ? undefined : account.email,
                        routed: false,
                    },
                    now,
                    judgementOf(provider),
                ),
            ),
        ),
        // Routed accounts have no separate identity (label is the name).
        ...Object.entries(routed).flatMap(([provider, accounts]) =>
            accounts.map((account) =>
                planLimitRow(
                    provider,
                    { facts: routedAccountFacts(account), label: account.label, identity: undefined, routed: true },
                    now,
                    judgementOf(provider),
                ),
            ),
        ),
    ].toSorted((left, right) => {
        if (left.percent === undefined || right.percent === undefined) {
            return left.percent === right.percent ? left.label.localeCompare(right.label) : left.percent === undefined ? 1 : -1;
        }
        return right.percent - left.percent || left.label.localeCompare(right.label);
    });
};

// Aggregated by provider: rows don't scale to dozens of accounts, so capacity is a band count, not an average.

// Worst-first order, shared by the bar, legend and sentence so none disagree about which end is bad.
export const PLAN_LIMIT_BANDS = [`blocked`, `spent`, `tight`, `room`, `unread`, `none`] as const;
export type PlanLimitBand = (typeof PLAN_LIMIT_BANDS)[number];

// Straight off the verdict. `blocked` and `none` aren't fullness levels — one can serve nothing whatever its meters
// say, the other publishes no meters at all — so both are counted beside the capacity bar rather than inside it. A
// bench that lifts by itself is waited out like a spent pool, so it counts as one.
export const planLimitBand = (row: Pick<PlanLimitRow, `state` | `readable`>): PlanLimitBand => {
    switch (row.state.kind) {
        case `blocked`:
            return row.state.fix === `wait` ? `spent` : `blocked`;
        case `spent`:
            return `spent`;
        case `ready`:
            return SPENT_UTILIZATION - row.state.room >= TIGHT_PERCENT ? `tight` : `room`;
        case `unknown`:
            return row.readable ? `unread` : `none`;
    }
};

// Sentence fragments, not headings — read as "3 with room · 1 tight". Built when read, in the reader's language.
export const planLimitBandLabel = (band: PlanLimitBand): string => {
    switch (band) {
        case `blocked`:
            return t(`chat.planLimitBand.blocked`);
        case `spent`:
            return t(`chat.planLimitBand.spent`);
        case `tight`:
            return t(`chat.planLimitBand.tight`);
        case `room`:
            return t(`chat.planLimitBand.room`);
        case `unread`:
            return t(`chat.planLimitBand.unread`);
        case `none`:
            return t(`chat.planLimitBand.none`);
    }
};

// Same three tones a percentage uses everywhere, so the bar and its meters agree. `unread`/`none` are
// achromatic on purpose: absence of a reading, not a severity.
export const planLimitBandTone = (band: PlanLimitBand): string =>
    band === `spent` || band === `blocked` ? `text-danger` : band === `tight` ? `text-warning` : band === `room` ? `text-success` : `text-muted`;
// The tight band drawn in the colour a tight account's own bar wears (meterTint, mid-band), since beside `room` the
// warning tone alone is near-identical in some looks.
const TIGHT_LEFT_MID = 10;
export const planLimitBandTint = (band: PlanLimitBand): { color?: string } => (band === `tight` ? meterTint(100 - TIGHT_LEFT_MID) : {});

export type PlanLimitCounts = Record<PlanLimitBand, number>;

const countBands = (rows: readonly PlanLimitRow[]): PlanLimitCounts => {
    const counts: PlanLimitCounts = { blocked: 0, spent: 0, tight: 0, room: 0, unread: 0, none: 0 };
    for (const row of rows) {
        counts[planLimitBand(row)] += 1;
    }
    return counts;
};

// Soonest pool reopening, in epoch seconds; past resets are ignored — that pool has already reopened.
const nextReset = (rows: readonly PlanLimitRow[], now: number): number | undefined => {
    const upcoming = rows.flatMap((row) =>
        row.pools.flatMap((pool) => (pool.resetsAt !== undefined && pool.resetsAt * 1000 > now ? [pool.resetsAt] : [])),
    );
    return upcoming.length === 0 ? undefined : Math.min(...upcoming);
};

export interface PlanLimitGroup {
    readonly provider: AgentProvider;
    readonly rows: readonly PlanLimitRow[];
    readonly counts: PlanLimitCounts;
    // Account gating this provider first; what the group row states instead of its own percentage.
    readonly tightest: PlanLimitRow | undefined;
    readonly nextResetAt: number | undefined;
    // Last refusal for this provider, already read against what's happened since (refusalNote).
    readonly refusal: RefusalNote | undefined;
    // Account the refusal named, if still connected; only for placement, not for deciding whether it's answered.
    readonly refusedRow: PlanLimitRow | undefined;
}

// One group per provider, most-constrained account first, groups ordered the same way — closest to gating a
// turn first, unread providers sink.
export const planLimitGroups = (
    rows: readonly PlanLimitRow[],
    refusals: Readonly<Record<string, readonly ProviderRefusal[]>> = {},
    now: number = Date.now(),
): PlanLimitGroup[] => {
    const byProvider = new Map<AgentProvider, PlanLimitRow[]>();
    for (const row of rows) {
        const group = byProvider.get(row.provider) ?? [];
        group.push(row);
        byProvider.set(row.provider, group);
    }
    return [...byProvider.entries()]
        .map(([provider, groupRows]): PlanLimitGroup => {
            const tightest = groupRows.find((row) => row.percent !== undefined);
            const refusal = newestRefusal(refusals[provider] ?? []);
            return {
                provider,
                rows: groupRows,
                counts: countBands(groupRows),
                tightest,
                nextResetAt: nextReset(groupRows, now),
                refusal: refusalNote(
                    refusal,
                    groupRows.map((row) => row.facts),
                    now,
                ),
                refusedRow: groupRows.find((row) => row.account === refusal?.account),
            };
        })
        .toSorted((left, right) => (right.tightest?.percent ?? -1) - (left.tightest?.percent ?? -1) || left.provider.localeCompare(right.provider));
};

// Provider's own words, quoted while current; once answered they move to `detail` as a footnote.
const REFUSAL_CONDITION: Record<ProviderRefusal["kind"], () => string> = {
    limit: () => t(`chat.usageStatus.refusedLimit`),
    auth: () => t(`chat.usageStatus.refusedAuth`),
    // Not "refused its credential": the credential is fine, the plan turned the account away.
    entitlement: () => t(`chat.usageStatus.refusedEntitlement`),
};
const REFUSAL_ANSWERED: Record<ProviderRefusal["kind"], () => string> = {
    limit: () => t(`chat.usageStatus.answeredLimit`),
    auth: () => t(`chat.usageStatus.answeredAuth`),
    entitlement: () => t(`chat.usageStatus.answeredEntitlement`),
};

export interface RefusalNote {
    // Provider's own sentence while current; what's happened since once it's answered.
    readonly line: string;
    // What happened and when, without the provider's sentence: the lead a surface with room for two lines sets apart.
    readonly headline: string;
    // Provider's own words in both states; the hover once `line` stops printing them.
    readonly detail: string;
    // Alarm vs footnote; never hidden either way, just less urgent once answered.
    readonly current: boolean;
}

// Whether the refusal is over is the contract's call (refusalVerdict, the one the daemon judges by); this only says it.
export const refusalNote = (refusal: ProviderRefusal | undefined, accounts: readonly ServiceFacts[], now: number = verdictNow()): RefusalNote | undefined => {
    if (refusal === undefined) {
        return undefined;
    }
    const verdict = refusalVerdict(refusal, accounts, sandboxNow(now));
    const answer = verdict === `gone` ? t(`chat.usageStatus.accountGone`) : verdict === `answered` ? REFUSAL_ANSWERED[refusal.kind]() : undefined;
    const opening = `${REFUSAL_CONDITION[refusal.kind]()} ${formatAge(refusal.at, now)}`;
    return {
        line: answer === undefined ? `${opening}, ${refusal.message}` : `${opening}, ${answer}.`,
        headline: opening,
        detail: refusal.message,
        current: answer === undefined,
    };
};

// The newest refusal (of `model`, so one family's limit never annotates another's) read against everything since: what the
// composer footer and Agent tab print. Whether it still stands is the same verdict liveUsage pins a pool by.
export const refusalFor = (provider: AgentProvider, now: number = verdictNow(), model?: ModelRef): RefusalNote | undefined =>
    refusalNote(lastRefusalOf(provider, model, now), providerFacts(provider), now);

/** The newest refusal a provider has on file (scoped to `model` when given): the one a surface with room for a single line names. */
export const lastRefusalOf = (provider: AgentProvider, model?: ModelRef, now: number = verdictNow()): ProviderRefusal | undefined =>
    newestRefusal(refusalsForModel(refusalsOf(provider), providerFacts(provider), model, sandboxNow(now)));

// Readings that stopped moving, grouped by the provider's reason: four accounts Google wants verified are one sentence,
// not four. Each group carries its own oldest age, the one its numbers are as old as.
export interface PlanLimitUnread {
    readonly reason: string;
    readonly rows: readonly PlanLimitRow[];
    // The oldest last-successful read among them, what their numbers are as old as.
    readonly lastReadAt: number | undefined;
}

// Most accounts first, like attentionGroups.
export const unreadGroups = (rows: readonly PlanLimitRow[]): PlanLimitUnread[] => {
    const byReason = new Map<string, PlanLimitRow[]>();
    for (const row of rows) {
        if (row.unread !== undefined) {
            byReason.set(row.unread.reason, [...(byReason.get(row.unread.reason) ?? []), row]);
        }
    }
    return [...byReason]
        .map(([reason, grouped]): PlanLimitUnread => {
            const ages = grouped.flatMap((row) => (row.measuredAt === undefined ? [] : [row.measuredAt]));
            return { reason, rows: grouped, lastReadAt: ages.length === 0 ? undefined : Math.min(...ages) };
        })
        .toSorted((left, right) => right.rows.length - left.rows.length || left.reason.localeCompare(right.reason));
};

/** What a blocked account is waiting on, by who can fix it: the heading a group of them is named by, in the reader's language. */
export const accountFixLabel = (fix: AccountFix): string => t(`chat.accountFix.${fix}`);

// Accounts held back until a person acts, grouped by who that is, since the instruction belongs to the fix and not to
// each name: thirty expired sign-ins are one instruction, not thirty. Each row's own reason stays on the row. A bench
// that lifts by itself (`wait`) needs nobody, so it is not here.
export interface PlanLimitAttention {
    readonly fix: AccountFix;
    readonly rows: readonly (PlanLimitRow & { readonly state: Extract<AccountState, { kind: `blocked` }> })[];
    // Their reasons, each once, in row order: what the provider said, beside the fix's own name.
    readonly reasons: readonly string[];
}

const FIX_ORDER: readonly AccountFix[] = [`reconnect`, `verify`, `admin`];

// Most accounts first, so the condition holding the most of the fleet back leads.
export const attentionGroups = (rows: readonly PlanLimitRow[]): PlanLimitAttention[] =>
    FIX_ORDER.map((fix) => {
        const held = rows.flatMap((row) => (row.state.kind === `blocked` && row.state.fix === fix ? [{ ...row, state: row.state }] : []));
        return { fix, rows: held, reasons: [...new Set(held.map((row) => row.state.reason))] };
    })
        .filter((group) => group.rows.length > 0)
        .toSorted((left, right) => right.rows.length - left.rows.length);

export interface PlanLimitSummary {
    readonly accounts: number;
    readonly counts: PlanLimitCounts;
    readonly nextResetAt: number | undefined;
    // Accounts needing manual action only; a spent pool isn't broken, it already refills on its own schedule.
    readonly attention: readonly PlanLimitAttention[];
}

export const planLimitSummary = (rows: readonly PlanLimitRow[], now: number = Date.now()): PlanLimitSummary => ({
    accounts: rows.length,
    counts: countBands(rows),
    nextResetAt: nextReset(rows, now),
    attention: attentionGroups(rows),
});
