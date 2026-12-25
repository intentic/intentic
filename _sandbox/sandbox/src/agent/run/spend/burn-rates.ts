import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { GOOGLE_GEMINI_GROUP, GOOGLE_THIRD_PARTY_GROUP, legacyWindowId, PLAN_GROUP, windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import { providerTraits } from "@intentic/sandbox-contract/models/providers/provider-traits";
import { z } from "zod";
import { defineDocument } from "../../../store/evolution/documents.js";
import { openDocument } from "../../../store/open-document.js";
import { type Anchor, averaged, MIN_PACE_MS, type PoolAnchor, stepAnchor, stepPool } from "./burn-learning.js";
import { accountTokensBetween, METER_RETAIN_MS, providerTokensBetween } from "./token-meter.js";
import { opt } from "../../../opt.js";

/* WHAT THIS SANDBOX HAS LEARNED OF HOW FAST ITS AGENTS SPEND, at <historyRoot>/burn-rates.json, kept across restarts
   since each figure takes a window's worth of readings to settle:
   - per account and window: what one point of the window costs in the meter's unit (burn-learning.ts); for a routed
     provider, whose turns no account is filed under, the same for its pool as a whole, under POOL_ACCOUNT;
   - per provider and model: what a turn on it spends an hour, how long a child's turn on it runs, and both again for the
     turn a child opens with.

   A CHILD'S OPENING TURN IS LEARNED APART. It carries the whole brief; the turns after it answer one message. Averaged
   together, a new Opus child was planned at 0.44 hours and 2.7M units an hour on 2026-12-25, when the 119 opening turns
   that completed from the 21st on ran 1.54 hours at 4.7M, and six children placed on a window past 60% emptied it within
   the hour.
   The fan-out planner (fan-out-budget.ts) projects from these, and from its priors where nothing was learned yet. */

const AverageSchema = z.object({ value: z.number(), samples: z.number().int().nonnegative(), at: z.number() });

const ModelPaceSchema = z.object({
    // Meter units an hour, over turns that ran at least MIN_PACE_MS.
    tokensPerHour: AverageSchema.optional(),
    // Hours a child's turn on it ran, start to end.
    childHours: AverageSchema.optional(),
    // The same two over the turns children opened with.
    opening: z.object({ tokensPerHour: AverageSchema.optional(), hours: AverageSchema.optional() }).optional(),
});

export const BurnRatesSchema = z.object({
    // `${provider}\u0000${account}` → window id (or pre-group pool key on earlier files) → what one point costs.
    points: z.record(z.string(), z.record(z.string(), AverageSchema)),
    // `${provider}/${model}` → its pace.
    models: z.record(z.string(), ModelPaceSchema),
});
export type BurnRatesValue = z.infer<typeof BurnRatesSchema>;

export const burnRatesDocument = defineDocument({
    root: "history",
    path: "burn-rates.json",
    // Each model's learned pace, read off the same accounts account-usage.json carries: travels with them.
    portability: "carry",
    schema: BurnRatesSchema,
});

/** A turn's end, as its model's pace is learned from it. */
export interface EndedTurn {
    readonly provider: string;
    readonly model: string | undefined;
    readonly startedAt: number;
    readonly endedAt: number;
    readonly weighted: number;
    // Only a completed child turn teaches duration. Every metered turn can still teach pace.
    readonly child: boolean;
    // The turn a child opened with, completed or not.
    readonly opening: boolean;
}

export interface ModelPace {
    readonly tokensPerHour?: number;
    readonly childHours?: number;
    readonly opening?: { readonly tokensPerHour?: number; readonly hours?: number };
}

export interface BurnRates {
    // Loaded before anything is asked of it, once; the planner awaits it so its answers never come from an empty start.
    readonly ready: () => Promise<void>;
    // What one point of this account's window costs, where learned.
    readonly tokensPerPoint: (provider: string, account: string, windowId: string) => number | undefined;
    readonly modelPace: (provider: string, model: string) => ModelPace | undefined;
    // A reading landed: each window's interval stepped on.
    readonly reading: (provider: string, account: string, usage: AccountUsage) => Promise<void>;
    readonly turnEnded: (turn: EndedTurn) => Promise<void>;
}

const CURRENT_GROUPS = [PLAN_GROUP, GOOGLE_THIRD_PARTY_GROUP, GOOGLE_GEMINI_GROUP];
const isCurrentGroupId = (key: string): boolean => CURRENT_GROUPS.some((group) => key === group || key.startsWith(`${group}:`));

// Direct hit on the window id, else any pre-group pool key (`five_hour`, `seven_day`) stored in burn-rates.json
// before allowance groups whose mapped id matches it, newest first. Stored files are not rewritten.
const learnedPoint = (windows: Readonly<Record<string, z.infer<typeof AverageSchema>>> | undefined, windowId: string): number | undefined => {
    if (windows === undefined) {
        return undefined;
    }
    const direct = windows[windowId];
    if (direct !== undefined) {
        return direct.value;
    }
    return Object.entries(windows)
        .filter(([stored]) => !isCurrentGroupId(stored) && legacyWindowId(stored) === windowId)
        .toSorted((left, right) => right[1].at - left[1].at)[0]?.[1].value;
};

const pointsKey = (provider: string, account: string): string => `${provider}\u0000${account}`;

/** The account a routed provider's pool figure is learned and read under: the planner judges its accounts as one. */
export const POOL_ACCOUNT = "*";

// Whether the provider's children are judged as one pool of its accounts (budget-planner.ts): every provider but the one
// whose turns the sandbox places on an account itself.
const routedProvider = (provider: string): boolean => providerTraits(provider)?.childPlacement !== "per-account";
const modelKey = (provider: string, model: string): string => `${provider}/${model}`;

const empty = (): BurnRatesValue => ({ points: {}, models: {} });

export interface BurnRatesDeps {
    readonly path: string;
    // What the meter saw on an account in [from, to); the live meter by default.
    readonly metered?: (provider: string, account: string, from: number, to: number) => number;
    // What the meter saw on the provider as a whole in [from, to), for its pool; the live meter by default.
    readonly providerMetered?: (provider: string, from: number, to: number) => number;
    // Whether the provider's accounts are one pool to the planner; read off its traits by default.
    readonly pooled?: (provider: string) => boolean;
    readonly now?: () => number;
}

export const createBurnRates = ({ path, metered = accountTokensBetween, providerMetered = providerTokensBetween, pooled = routedProvider, now = Date.now }: BurnRatesDeps): BurnRates => {
    const file = openDocument(burnRatesDocument, path, { fallback: empty });
    let value: BurnRatesValue = empty();
    // allow(silent-catch): an unreadable file starts the learning afresh; nothing it held is load-bearing.
    const loading = file.read().then(
        (read) => {
            value = read;
        },
        () => undefined,
    );
    // Each window's open interval, in memory: a restart opens it again from the next reading.
    const anchors = new Map<string, Anchor>();
    // Each routed provider's open interval per window kind, in memory the same way.
    const pools = new Map<string, PoolAnchor>();
    const save = async (): Promise<void> => {
        // allow(silent-catch): a figure that fails to persist is still held in memory and written with the next one.
        await file.update(() => value).catch(() => undefined);
    };
    const meteredFor =
        (provider: string, account: string) =>
        (from: number, to: number): number | undefined =>
            now() - from > METER_RETAIN_MS ? undefined : metered(provider, account, from, to);
    const poolMeteredFor =
        (provider: string) =>
        (from: number, to: number): number | undefined =>
            now() - from > METER_RETAIN_MS ? undefined : providerMetered(provider, from, to);
    const learn = (key: string, windowId: string, tokensPerPoint: number, at: number): void => {
        const windows = { ...value.points[key], [windowId]: averaged(value.points[key]?.[windowId], tokensPerPoint, at) };
        value = { ...value, points: { ...value.points, [key]: windows } };
    };
    return {
        ready: () => loading,
        tokensPerPoint: (provider, account, windowId) => learnedPoint(value.points[pointsKey(provider, account)], windowId),
        modelPace: (provider, model) => {
            const pace = value.models[modelKey(provider, model)];
            return pace === undefined
                ? undefined
                : {
                      ...opt("tokensPerHour", pace.tokensPerHour?.value),
                      ...opt("childHours", pace.childHours?.value),
                      ...opt("opening", pace.opening && { ...opt("tokensPerHour", pace.opening.tokensPerHour?.value), ...opt("hours", pace.opening.hours?.value) }),
                  };
        },
        reading: async (provider, account, usage) => {
            await loading;
            let learned = false;
            const key = pointsKey(provider, account);
            const poolKey = pointsKey(provider, POOL_ACCOUNT);
            const routed = pooled(provider);
            for (const window of windowsOf(usage)) {
                const point = { utilization: window.utilization, resetsAt: window.resetsAt, at: usage.measuredAt };
                const anchorKey = `${key}\u0000${window.id}`;
                const step = stepAnchor(anchors.get(anchorKey), point, meteredFor(provider, account));
                anchors.set(anchorKey, step.anchor);
                if (step.tokensPerPoint !== undefined) {
                    learn(key, window.id, step.tokensPerPoint, usage.measuredAt);
                    learned = true;
                }
                if (routed) {
                    const poolAnchorKey = `${poolKey}\u0000${window.id}`;
                    const pool = stepPool(pools.get(poolAnchorKey), account, point, poolMeteredFor(provider));
                    pools.set(poolAnchorKey, pool.pool);
                    if (pool.tokensPerPoint !== undefined) {
                        learn(poolKey, window.id, pool.tokensPerPoint, usage.measuredAt);
                        learned = true;
                    }
                }
            }
            if (learned) {
                await save();
            }
        },
        turnEnded: async (turn) => {
            await loading;
            const lasted = turn.endedAt - turn.startedAt;
            if (turn.model === undefined || lasted <= 0) {
                return;
            }
            const key = modelKey(turn.provider, turn.model);
            const before = value.models[key] ?? {};
            const paced = lasted >= MIN_PACE_MS && turn.weighted > 0;
            if (!paced && !turn.child) {
                return;
            }
            const pace = (known: z.infer<typeof AverageSchema> | undefined) => (paced ? averaged(known, (turn.weighted / lasted) * 3_600_000, turn.endedAt) : known);
            const ran = (known: z.infer<typeof AverageSchema> | undefined) => (turn.child ? averaged(known, lasted / 3_600_000, turn.endedAt) : known);
            const next = {
                ...before,
                ...opt("tokensPerHour", pace(before.tokensPerHour)),
                ...opt("childHours", ran(before.childHours)),
                ...opt("opening", turn.opening ? { ...opt("tokensPerHour", pace(before.opening?.tokensPerHour)), ...opt("hours", ran(before.opening?.hours)) } : before.opening),
            };
            value = { ...value, models: { ...value.models, [key]: next } };
            await save();
        },
    };
};
