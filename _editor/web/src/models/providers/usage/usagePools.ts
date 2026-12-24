import type { AccountUsage, AllowanceGroup, UsageWindow, WindowGates } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import {
    bindingWindow,
    byGroup,
    groupOfWindow,
    type ModelRef,
    namedPeriod,
    PLAN_GROUP,
    provenFull,
    sameGates,
    scopedWindow,
    SPENT_UTILIZATION,
    windowPeriod,
    type WindowPeriod,
    windowsAbove,
} from "@intentic/sandbox-contract/models/plan-pools";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import { t } from "@intentic/ui/i18n";

// How an account's allowance groups and windows are labeled, ordered, scoped, and walked by `within` for every
// display surface (usageStatus, UsageMeter, PlanLimitsPanel, ChatCapacityRail, ChatCommandResult).

// Model-id words are lowercase wire names ("opus", "gpt"); humanize those when no provider label names the slice.
const formatGateWord = (name: string): string =>
    /^[a-z0-9-]+$/u.test(name) && name === name.toLowerCase() ? humanizeModelId(name) : name;

const gateScopeText = (gates: WindowGates): string | undefined =>
    gates === `all` || gates === `none` ? undefined : gates.models.map(formatGateWord).join(`, `);

const windowScopeText = (window: UsageWindow, group?: Pick<AllowanceGroup, `id` | `label` | `gates`>): string | undefined => {
    if (group !== undefined && group.id !== PLAN_GROUP) {
        if (window.gates !== `all` && window.gates !== `none` && !sameGates(window.gates, group.gates)) {
            return gateScopeText(window.gates);
        }
        return group.label ?? gateScopeText(window.gates);
    }
    return gateScopeText(window.gates);
};

const legacyWindowName = (id: string): string | undefined => {
    switch (id) {
        case `seven_day_oauth_apps`:
            return t(`chat.usageStatus.weeklyThirdParty`);
        case `seven_day_overage_included`:
            return t(`chat.usageStatus.weeklyOverage`);
        case `overage`:
            return t(`chat.usageStatus.overageCredits`);
        default:
            return undefined;
    }
};

const scopedPeriodLabel = (short: string, label: string): string => {
    switch (short) {
        case `5h`:
            return t(`chat.usageStatus.fiveHourScoped`, { label });
        case `wk`:
            return t(`chat.usageStatus.weeklyScoped`, { label });
        case `mo`:
            return t(`chat.usageStatus.monthlyScoped`, { label });
        default:
            return t(`chat.usageStatus.periodScoped`, { period: short, label });
    }
};

const unscopedPeriodLabel = (short: string): string => {
    switch (short) {
        case `5h`:
            return t(`chat.usageStatus.fiveHourSession`);
        case `wk`:
            return t(`chat.usageStatus.weeklyAllModels`);
        case `mo`:
            return t(`chat.usageStatus.monthlyAllModels`);
        default:
            return t(`chat.usageStatus.periodAllModels`, { period: short });
    }
};

/**
 * Display label for a window in its group: provider's own window label wins when complete (already states a period or
 * belongs to an unknown-length window); a bare slice name ("Fable", "Cowork") gets its stated period; and an unlabeled
 * window is named by its stated period (`windowPeriod`) plus its model or group scope.
 */
export const usageWindowLabel = (window: UsageWindow, group?: Pick<AllowanceGroup, `id` | `label` | `gates`>): string => {
    const period = windowPeriod(window);
    if (window.label !== undefined) {
        if (period === undefined || namedPeriod({ kind: ``, label: window.label }) !== undefined) {
            // ChatGPT names a model its plan lacks by its bare id.
            return formatGateWord(window.label);
        }
        return scopedPeriodLabel(period.short, window.label);
    }
    const legacy = legacyWindowName(window.id);
    if (legacy !== undefined) {
        return legacy;
    }
    const scope = windowScopeText(window, group);
    if (period === undefined) {
        return scope ?? window.id;
    }
    if (scope !== undefined) {
        return scopedPeriodLabel(period.short, scope);
    }
    return window.gates === `all` ? unscopedPeriodLabel(period.short) : scopedPeriodLabel(period.short, window.id);
};

// Wider gates before narrower (`all` -> `{ models }` -> `none`), matching allowances/build.ts.
const gateRank = (gates: WindowGates): number => (gates === `all` ? 0 : gates === `none` ? 2 : 1);

// List account ceilings outermost-first (longest stated period first, unknown length last), each parent immediately
// followed by the windows sitting `within` it, so a spent outer allowance always precedes a replenishing short window.
const orderGroupWindows = (group: AllowanceGroup): UsageWindow[] => {
    const byId = new Map(group.windows.map((window) => [window.id, window] as const));
    const parentOf = new Map<UsageWindow, UsageWindow>();
    for (const window of group.windows) {
        const holder = window.within === undefined || window.within === window.id ? undefined : byId.get(window.within);
        if (holder !== undefined) {
            parentOf.set(window, holder);
        }
    }
    const compare = (left: UsageWindow, right: UsageWindow): number =>
        (right.periodSeconds ?? -1) - (left.periodSeconds ?? -1) ||
        gateRank(left.gates) - gateRank(right.gates) ||
        usageWindowLabel(left, group).localeCompare(usageWindowLabel(right, group));
    const childrenOf = (parent: UsageWindow | undefined): UsageWindow[] =>
        group.windows.filter((window) => parentOf.get(window) === parent).toSorted(compare);
    const ordered: UsageWindow[] = [];
    const seen = new Set<UsageWindow>();
    const visit = (window: UsageWindow): void => {
        if (seen.has(window)) {
            return;
        }
        seen.add(window);
        ordered.push(window);
        for (const child of childrenOf(window)) {
            visit(child);
        }
    };
    for (const root of childrenOf(undefined)) {
        visit(root);
    }
    // Any window stuck in a synthetic cycle still appears rather than being dropped silently.
    for (const window of group.windows) {
        visit(window);
    }
    return ordered;
};

// A reading's groups as every surface lists them, whatever order its reader found them in.
const orderedGroups = (usage: AccountUsage): readonly AllowanceGroup[] => usage.groups.toSorted((left, right) => byGroup(left.id, right.id));

export const orderedWindows = (usage: AccountUsage): UsageWindow[] => orderedGroups(usage).flatMap(orderGroupWindows);

export interface PlanLimitPool {
    readonly id: string;
    readonly group: string;
    readonly groupLabel?: string | undefined;
    readonly within?: string | undefined;
    readonly depth: number;
    readonly capped: boolean;
    readonly label: string;
    // The provider's own name (UsageWindow.label), kept apart from our translated label so poolScope and group headings read it.
    readonly name?: string | undefined;
    // How long its window runs, where the provider's answer said (UsageWindow.periodSeconds); never guessed.
    readonly periodSeconds?: number | undefined;
    // Unrounded: any utilization below the spent line still has room.
    readonly percent: number;
    readonly resetsAt: number | undefined;
    // When it would be empty at the pace it is being spent (UsageWindow.runsOutAt), where that comes before its reset.
    readonly runsOutAt?: number | undefined;
    // Which models this pool gates; a percentage alone can't say whether it blocks anything you run.
    readonly gates: WindowGates;
    readonly groupGates?: WindowGates | undefined;
    // Read in whole percents (UsageWindow.rounded): at 100 it is at the line, not proven spent.
    readonly rounded?: boolean | undefined;
    // When the window it was last read in closed (UsageWindow.lapsedAt): `percent` is then the floor, not a reading.
    readonly lapsedAt?: number | undefined;
    // When the provider stopped reporting it (UsageWindow.missingSince): `percent` is the last figure it gave.
    readonly missingSince?: number | undefined;
}

// One reading as its pools: grouped, ordered, and placed under `within` — the shared basis for every plan-limit display.
export const usagePools = (usage: AccountUsage): readonly PlanLimitPool[] =>
    orderedGroups(usage).flatMap((group) =>
        orderGroupWindows(group).map((window): PlanLimitPool => {
            const above = windowsAbove(group, window);
            return {
                id: window.id,
                group: group.id,
                groupLabel: group.label,
                within: window.within,
                depth: above.length,
                capped: above.some(provenFull),
                label: usageWindowLabel(window, group),
                name: window.label,
                periodSeconds: window.periodSeconds,
                percent: window.utilization,
                resetsAt: window.resetsAt,
                runsOutAt: window.runsOutAt,
                gates: window.gates,
                groupGates: group.gates,
                rounded: window.rounded,
                lapsedAt: window.lapsedAt,
                missingSince: window.missingSince,
            };
        }),
    );

// Short label for a pool's window length (e.g. "5h", "wk"), so a narrow rail can show both allowances instead
// of a bare percent. The rule lives in the contract (windowPeriod), since the daemon retires a reading with no
// published reset by the same window length this column names it by. Never guessed off words.
export type PoolPeriod = WindowPeriod;

/** Stated window length behind a pool, and the short token a narrow column names it by; undefined when unknown. */
export const poolPeriod = (pool: Pick<PlanLimitPool, `periodSeconds`>): PoolPeriod | undefined => windowPeriod(pool);

const stripModelsWord = (text: string): string => text.replace(/\s+models?$/iu, ``);

// What this window is scoped to for a narrow column (without repeating the period): reads off the group's label, the
// provider's slice name, or the model names directly rather than splitting English period words.
export const poolScope = (pool: Pick<PlanLimitPool, `group` | `groupLabel` | `groupGates` | `name` | `gates`>): string | undefined => {
    if (pool.gates === `all` || pool.gates === `none`) {
        return undefined;
    }
    const narrowsGroup = pool.groupGates !== undefined && !sameGates(pool.gates, pool.groupGates);
    if (pool.group !== PLAN_GROUP && pool.groupLabel !== undefined && !narrowsGroup) {
        return stripModelsWord(pool.groupLabel);
    }
    if (pool.name !== undefined && namedPeriod({ kind: ``, label: pool.name }) === undefined) {
        return stripModelsWord(pool.name);
    }
    return stripModelsWord(gateScopeText(pool.gates) ?? ``);
};

/** A pool placed under the allowance it spends into by walking `within`: the 5-hour session sits inside the week. */
export interface PlacedPool<T> {
    readonly item: T;
    // 0 for an outermost allowance, 1 for one inside it, and so on.
    readonly depth: number;
    // The direct holder named by `within`, when present.
    readonly parent: T | undefined;
    // Set when an ancestor holding this one is proven spent: then this one's room can't be used until that one reopens.
    readonly capped: boolean;
    // The outermost spent ancestor this pool waits on when `capped` is true.
    readonly heldBy: T | undefined;
}

/** Whether a pool is proven spent: at the contract's spent line, which a provider's rounded 100 does not prove. */
export const poolSpent = (pool: Pick<PlanLimitPool, `percent` | `rounded`>): boolean =>
    pool.percent >= SPENT_UTILIZATION && pool.rounded !== true;

const poolKey = (pool: Pick<PlanLimitPool, `group` | `id`>): string => `${pool.group}\0${pool.id}`;

// Walks `within` in the same group (guarding cycles) so callers get depth, parent, `capped` and the spent ancestor
// `heldBy`, ordered with every parent before its children. `shares` narrows which pools may hold which when a pooled
// row combines allowances from different accounts.
export const walkPools = <T>(
    items: readonly T[],
    poolOf: (item: T) => PlanLimitPool,
    shares: (outer: T, inner: T) => boolean = () => true,
): readonly PlacedPool<T>[] => {
    const byKey = new Map(items.map((item) => [poolKey(poolOf(item)), item] as const));
    const parentOf = new Map<T, T>();
    for (const item of items) {
        const pool = poolOf(item);
        const holder = pool.within === undefined || pool.within === pool.id ? undefined : byKey.get(`${pool.group}\0${pool.within}`);
        if (holder !== undefined && holder !== item && shares(holder, item)) {
            parentOf.set(item, holder);
        }
    }
    const ancestorsOf = (item: T): readonly T[] => {
        const above: T[] = [];
        let cursor = parentOf.get(item);
        while (cursor !== undefined && cursor !== item && !above.includes(cursor)) {
            above.push(cursor);
            cursor = parentOf.get(cursor);
        }
        return above;
    };
    const placed: PlacedPool<T>[] = [];
    const seen = new Set<T>();
    const visit = (item: T): void => {
        if (seen.has(item)) {
            return;
        }
        seen.add(item);
        const above = ancestorsOf(item);
        const heldBy = above.findLast((ancestor) => poolSpent(poolOf(ancestor)));
        placed.push({ item, depth: above.length, parent: parentOf.get(item), capped: heldBy !== undefined, heldBy });
        for (const child of items.filter((candidate) => parentOf.get(candidate) === item)) {
            visit(child);
        }
    };
    for (const root of items.filter((item) => parentOf.get(item) === undefined)) {
        visit(root);
    }
    for (const item of items) {
        visit(item);
    }
    return placed;
};

const stripGroupPrefix = (label: string, groupLabel: string): string | undefined => {
    const prefix = `${groupLabel.toLowerCase()} · `;
    return label.toLowerCase().startsWith(prefix) ? label.slice(prefix.length).trim() || undefined : undefined;
};

// A window under its group's heading: named by how long it runs, in our words whatever the provider calls it (Google's
// "Weekly Limit Remaining" read "Remaining 100% left"), and by the models it narrows the group to. The provider's name
// stands where nothing says its length, or where ours has no word for one.
const inGroupLabel = (pool: PlanLimitPool, groupLabel: string): string => {
    const named = pool.name === undefined || pool.name === groupLabel ? undefined : (stripGroupPrefix(pool.name, groupLabel) ?? pool.name);
    const period = poolPeriod(pool);
    const narrowsGroup = pool.groupGates !== undefined && !sameGates(pool.gates, pool.groupGates);
    if (narrowsGroup && pool.gates !== `all` && pool.gates !== `none`) {
        const slice = named ?? gateScopeText(pool.gates) ?? pool.id;
        return period === undefined || namedPeriod({ kind: ``, label: slice }) !== undefined ? slice : scopedPeriodLabel(period.short, slice);
    }
    if (period === undefined) {
        return named ?? pool.name ?? pool.label;
    }
    switch (period.short) {
        case `5h`:
            return t(`chat.usageStatus.fiveHourSession`);
        case `wk`:
            return t(`chat.usageStatus.weekly`);
        case `mo`:
            return t(`chat.usageStatus.monthly`);
        default:
            return named ?? period.short;
    }
};

/**
 * The pools a turn could still spend: one inside a spent pool is left out, since none of its room can be used until that
 * one reopens (the owner, 2026-12-24: a full five hours beside a week at 0% is irrelevant).
 */
export const spendablePools = (pools: readonly PlanLimitPool[]): readonly PlanLimitPool[] =>
    walkPools(pools, (pool) => pool).flatMap((entry) => (entry.capped ? [] : [entry.item]));

/** A window as a table under its group's name lists it: "Weekly", "5-hour session", "Weekly · Opus". */
export const poolRowLabel = (pool: PlanLimitPool): string => inGroupLabel(pool, pool.groupLabel ?? ``);

/** The models a group meters, as a heading says it ("Claude and GPT"); undefined for a plan's whole allowance. */
export const poolGroupName = (pool: Pick<PlanLimitPool, `groupLabel`>): string | undefined =>
    pool.groupLabel === undefined ? undefined : stripModelsWord(formatGateWord(pool.groupLabel));

export interface PoolGroupSection {
    readonly id: string;
    readonly heading: string | undefined;
    readonly entries: readonly (PlacedPool<PlanLimitPool> & { readonly label: string })[];
}

/** Pools grouped by their allowance group, with a group heading where a family needs one without repeating a lone label. */
export const poolGroups = (pools: readonly PlanLimitPool[]): readonly PoolGroupSection[] => {
    const placed = walkPools(pools, (pool) => pool);
    const buckets = new Map<string, { readonly groupLabel: string | undefined; readonly entries: PlacedPool<PlanLimitPool>[] }>();
    for (const entry of placed) {
        const bucket = buckets.get(entry.item.group) ?? { groupLabel: entry.item.groupLabel, entries: [] };
        bucket.entries.push(entry);
        buckets.set(entry.item.group, bucket);
    }
    const multiNamed = [...buckets.values()].filter((bucket) => bucket.groupLabel !== undefined).length > 1;
    return [...buckets.entries()].map(([id, { groupLabel, entries }]) => {
        const showHeading =
            groupLabel !== undefined &&
            (entries.length > 1 || (multiNamed && entries.some((entry) => entry.item.periodSeconds !== undefined)));
        return {
            id,
            heading: showHeading ? groupLabel : undefined,
            entries: entries.map((entry) => ({
                ...entry,
                label: showHeading && groupLabel !== undefined ? inGroupLabel(entry.item, groupLabel) : entry.item.label,
            })),
        };
    });
};

// Which pool a model draws on: one pool per model when a plan meters them separately (plan-pools.ts decides which).

// One model's own pool, as much as the plan publishes: its figures plus the plan's name for it (e.g. "Opus"),
// for building a sentence about it.
export interface ModelAllowance {
    readonly name: string;
    readonly percent: number;
    readonly resetsAt: number | undefined;
    // When it would be empty at the pace it is being spent (UsageWindow.runsOutAt), where that comes before its reset.
    readonly runsOutAt?: number | undefined;
}

// The model's own pool, or undefined when the plan doesn't meter it separately, or nothing has been read yet.
// An ambiguous match answers nothing too — no sentence beats a wrong one.
export const modelAllowance = (usage: AccountUsage | undefined, model: ModelRef): ModelAllowance | undefined => {
    const pool = scopedWindow(usage, model);
    if (pool === undefined) {
        return undefined;
    }
    const group = groupOfWindow(usage, pool.id);
    const fallbackName =
        group !== undefined && group.id !== PLAN_GROUP && group.label !== undefined ? group.label : (gateScopeText(pool.gates) ?? pool.id);
    return { name: pool.label ?? fallbackName, percent: pool.utilization, resetsAt: pool.resetsAt };
};

// Binding pool, matched by id among the projected pools, so a headline number and its named pool
// never disagree.
export const bindingPool = (usage: AccountUsage, pools: readonly PlanLimitPool[], model: ModelRef | undefined): PlanLimitPool | undefined => {
    const window = bindingWindow(usage, model);
    return window === undefined ? undefined : pools.find((pool) => pool.id === window.id);
};
