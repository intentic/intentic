import { isDeepStrictEqual } from "node:util";
import type { AccountUsage, AllowanceGroup, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import {
    gatesModel,
    isModelEntitlement,
    mapWindows,
    placedWindows,
    provenFull,
    ruledOut,
    sameGates,
    uncoveredModels,
    windowLive,
    windowsOf,
    withWindows,
} from "@intentic/sandbox-contract/models/plan-pools";
import type { Logger } from "pino";
import type { AccountUsageStore } from "../account-usage.js";
import type { HeadroomReading, HeadroomTarget } from "../headroom.js";

// What a new reading of an account makes of the one it replaces. Upstream answers change shape without notice, and a
// reading that silently loses a window reads exactly like one whose window was never there: this is where such a loss
// stays visible instead.

// How far a reset may sit past a window's length and still be read as that window's: each reader works a reset out
// from a countdown.
const RESET_SLACK_MS = 2 * 60_000;

interface PlacedWindow {
    readonly group: AllowanceGroup;
    readonly window: UsageWindow;
}

// The window of the previous reading an unstated one of `next` is: in its group, over the same models, its length stated
// then, not named now, and its reset no further off than that length. Where two such windows fit (a reset 4h away fits
// a five-hour window and a week), the one whose reset it repeats; otherwise none, and the length stays unknown.
const statedBefore = (previous: AccountUsage, next: AccountUsage, group: AllowanceGroup, window: UsageWindow, taken: ReadonlySet<string>): UsageWindow | undefined => {
    const { resetsAt } = window;
    if (window.periodSeconds !== undefined || resetsAt === undefined) {
        return undefined;
    }
    const fits = (previous.groups.find((entry) => entry.id === group.id)?.windows ?? []).filter(
        (before) =>
            before.periodSeconds !== undefined &&
            !taken.has(before.id) &&
            sameGates(before.gates, window.gates) &&
            resetsAt * 1000 - next.measuredAt <= before.periodSeconds * 1000 + RESET_SLACK_MS,
    );
    if (fits.length <= 1) {
        return fits[0];
    }
    const repeated = fits.filter((before) => before.resetsAt !== undefined && Math.abs(before.resetsAt - resetsAt) * 1000 <= RESET_SLACK_MS);
    return repeated.length === 1 ? repeated[0] : undefined;
};

/**
 * A reading whose windows of unknown length are given the length (and id) the previous reading stated for them
 * (statedBefore). A length is the provider's word, and a reading that lacks it (Google's per-model view, standing in
 * while its summary is unreadable) does not unsay it: 2026-12-17, a Gemini allowance renewing every five hours was drawn
 * as a week while the summary was down, since the view had no length and the reader was made to state one.
 */
export const keepStatedLengths = (previous: AccountUsage | undefined, next: AccountUsage): AccountUsage => {
    if (previous === undefined) {
        return next;
    }
    const taken = new Set(windowsOf(next).map((window) => window.id));
    return mapWindows(next, (window, group) => {
        const before = statedBefore(previous, next, group, window, taken);
        if (before?.periodSeconds === undefined) {
            return window;
        }
        taken.add(before.id);
        return { ...window, id: before.id, periodSeconds: before.periodSeconds };
    });
};

// A window of the previous reading this one measures under its own id, or, where the previous one's length was not
// known, a window of this reading over the same models in the same group, its length now stated.
const measuredNow = (next: AccountUsage, group: AllowanceGroup, window: UsageWindow, live: readonly PlacedWindow[]): boolean =>
    windowsOf(next).some((fresh) => fresh.id === window.id) ||
    (window.periodSeconds === undefined && live.some((fresh) => fresh.group.id === group.id && sameGates(fresh.window.gates, window.gates)));

// Windows the previous reading named that this one does not measure (measuredNow), while their window is open, their
// models are still available, and no answered turn has already disproved a full carried one.
export const missingPools = (previous: AccountUsage | undefined, next: AccountUsage, now: number = Date.now()): PlacedWindow[] => {
    // A move to a free plan with no meter (Grok) retires the subscription's pools, including any spent ones.
    if (next.freeTier === true && next.groups.length === 0 && previous?.freeTier !== true) {
        return [];
    }
    const live = placedWindows(next).filter(({ window }) => window.lapsedAt === undefined && windowLive(window, next.measuredAt, now));
    const unavailableModels = next.unavailableModels ?? previous?.unavailableModels ?? "none";
    const contradicted = previous?.paidCredits === true ? undefined : previous?.contradicted;
    return placedWindows(previous).filter(({ group, window }) => {
        const gates = window.gates;
        const retired = gates !== "all" && gates !== "none" && gates.models.every((id) => gatesModel(unavailableModels, { id }));
        const disproved = contradicted !== undefined && provenFull(window) && gatesModel(gates, { id: contradicted.model });
        return (
            !isModelEntitlement(window) &&
            !retired &&
            !disproved &&
            !measuredNow(next, group, window, live) &&
            window.lapsedAt === undefined &&
            windowLive(window, previous?.measuredAt ?? 0, now)
        );
    });
};

// A reading whose source vouches that it names every window (`whole`) carries forward each window the previous one
// named and it does not, stamped with when it went missing: its last figure stays a valid floor until its window
// closes, and usageAt drops it then. A partial reading (a turn's stream, a pushed snapshot) replaces as it always did,
// and only keeps the models the last whole reading found no window for, less any its own windows now cover. Either
// keeps the lengths the previous reading stated (keepStatedLengths).
// `carry` false: a whole reading somebody pressed for is the provider's answer as it stands, so a window it no longer
// names is let go rather than carried. 2026-12-17: after a plan changed, the old plan's spent pool, which the provider
// had stopped reporting, kept an account at 0% for days, and a re-measure could not move it.
export const continueReading = (
    previous: AccountUsage | undefined,
    next: AccountUsage,
    whole: boolean,
    now: number = Date.now(),
    carry: boolean = whole,
): AccountUsage => {
    const placed = keepStatedLengths(previous, next);
    const carried =
        whole && carry
            ? missingPools(previous, placed, now).map(({ group, window }) => ({
                  group,
                  window: { ...window, missingSince: window.missingSince ?? Math.floor(next.measuredAt / 1000) },
              }))
            : [];
    const { uncovered: _stated, retiredModels: _listed, disabledModels: _disabled, ...rest } = withWindows(placed, carried);
    const windows = windowsOf(rest);
    const uncovered = (whole ? next.uncovered : (next.uncovered ?? previous?.uncovered))?.filter(
        (id) => !windows.some((window) => gatesModel(window.gates, { id })),
    );
    const unavailableModels = next.unavailableModels ?? previous?.unavailableModels;
    const usage: AccountUsage = { ...rest };
    // A failed tier check or a partial reading leaves the last known tier in force.
    if (next.freeTier === undefined && previous?.freeTier !== undefined) {
        usage.freeTier = previous.freeTier;
    }
    for (const key of ["retiredModels", "disabledModels"] as const) {
        const models = next[key] ?? previous?.[key];
        if (models !== undefined && models.length > 0) {
            usage[key] = models;
        }
    }
    if (uncovered !== undefined && uncovered.length > 0) {
        usage.uncovered = uncovered;
    }
    if (unavailableModels !== undefined) {
        usage.unavailableModels = unavailableModels;
    }
    return usage;
};

// How far a restated reset may sit from where it stood and still say the same: a provider works it out as it answers, and
// the reading is stamped once the answer has landed.
const RESTATED_SLACK_S = 15;

/** Whether a window's reset says what it said `elapsedS` before: the same instant, or one length ahead of each read. */
export const resetOnlyRestated = (
    before: Pick<UsageWindow, "utilization" | "resetsAt">,
    after: Pick<UsageWindow, "utilization" | "resetsAt">,
    elapsedS: number,
): boolean => {
    if (before.resetsAt === undefined || after.resetsAt === undefined) {
        return before.resetsAt === after.resetsAt;
    }
    const moved = after.resetsAt - before.resetsAt;
    // A window nothing was spent in opens on each read (model-pools.ts), so its reset stays one whole length away.
    const rolled = before.utilization === 0 && after.utilization === 0 && Math.abs(moved - elapsedS) <= RESTATED_SLACK_S;
    return rolled || Math.abs(moved) <= RESTATED_SLACK_S;
};

/** Whether a reading says only what the one it replaced said, at a later time: nothing but its clocks moved. */
export const onlyClockMoved = (previous: AccountUsage | undefined, next: AccountUsage): boolean => {
    const unclocked = (usage: AccountUsage) => ({
        ...usage,
        measuredAt: 0,
        groups: usage.groups.map((group) => ({ ...group, windows: group.windows.map(({ resetsAt: _resetsAt, runsOutAt: _runsOutAt, ...window }) => window) })),
    });
    if (previous === undefined || !isDeepStrictEqual(unclocked(previous), unclocked(next))) {
        return false;
    }
    const before = windowsOf(previous);
    const elapsedS = (next.measuredAt - previous.measuredAt) / 1000;
    return windowsOf(next).every((window, index) => {
        const was = before[index];
        return was !== undefined && resetOnlyRestated(was, window, elapsedS);
    });
};

// A swept reading, checked against the models its account serves and against the reading it replaces. A model no window
// gates is said (`uncovered`) rather than read as covered by whatever pools there are, and both gaps are logged once
// when they change rather than on every sweep: either is how an upstream answer that changed shape looks from here.
export const sweptReadings = (deps: {
    readonly store: Pick<AccountUsageStore, "read">;
    readonly logger: Logger;
}): ((target: HeadroomTarget, reading: HeadroomReading, pressed?: boolean) => Promise<AccountUsage>) => {
    const said = new Map<string, string>();
    const sayUncovered = (target: HeadroomTarget, uncovered: readonly string[]): void => {
        if ((said.get(target.key) ?? "") === uncovered.join(", ")) {
            return;
        }
        said.set(target.key, uncovered.join(", "));
        if (uncovered.length > 0) {
            deps.logger.warn(
                { account: target.key, provider: target.provider, uncovered },
                "headroom: this account serves models no pool in its reading covers, so their allowance is unknown; the provider may have stopped reporting it",
            );
        }
    };
    return async (target, reading, pressed = false) => {
        const now = Date.now();
        const previous = target.whole === true ? (await deps.store.read())[target.key] : undefined;
        const { groups, unavailableModels: stated } = reading;
        const usage: AccountUsage = { groups: [...groups], measuredAt: now };
        if (reading.freeTier !== undefined) {
            usage.freeTier = reading.freeTier;
        }
        if (stated !== undefined) {
            usage.unavailableModels = stated;
        }
        for (const key of ["retiredModels", "disabledModels"] as const) {
            if (reading[key] !== undefined) {
                usage[key] = [...reading[key]];
            }
        }
        if (reading.paidCredits === true) {
            usage.paidCredits = true;
        }
        const known: AccountUsage = {
            ...usage,
            unavailableModels: stated ?? previous?.unavailableModels,
            retiredModels: usage.retiredModels ?? previous?.retiredModels,
            disabledModels: usage.disabledModels ?? previous?.disabledModels,
        };
        const served = (await servedModels(target, deps.logger)).filter((model) => !ruledOut(known, model));
        const uncovered = uncoveredModels(windowsOf(usage), served);
        sayUncovered(target, uncovered);
        // Only a pool newly gone: one already marked missing was said when it went, unless this read lets it go.
        const gone = target.whole === true ? missingPools(previous, keepStatedLengths(previous, usage), now) : [];
        for (const { group, window: pool } of gone.filter(({ window }) => pressed || window.missingSince === undefined)) {
            deps.logger.warn(
                { account: target.key, provider: target.provider, pool: pool.id, group: group.label ?? group.id, label: pool.label, lastUtilization: pool.utilization },
                pressed
                    ? "headroom: a re-measure somebody asked for no longer names a pool the last reading did; it is let go, as a plan that changed would"
                    : "headroom: the provider stopped reporting a pool it reported before; its last reading stands until its window closes",
            );
        }
        return uncovered.length === 0 ? usage : { ...usage, uncovered };
    };
};

// A model list that cannot be read costs the check, never the reading.
const servedModels = async (target: HeadroomTarget, logger: Logger): Promise<readonly { readonly id: string }[]> => {
    try {
        return (await target.served?.()) ?? [];
    } catch (error) {
        logger.warn({ err: error, account: target.key }, "headroom: this account's models could not be listed, its reading is not checked for coverage");
        return [];
    }
};
