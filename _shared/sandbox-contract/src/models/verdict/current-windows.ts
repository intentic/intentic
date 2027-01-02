import type { AccountUsage, UsageWindow } from "../../schemas/providers/plan-limits.js";
import { mapWindows, windowsOf } from "../allowances/walk.js";
import { windowPeriod } from "./window-period.js";

// What a reading still says at a given instant: the first thing the serviceability rule does with every account's facts,
// so the daemon and every open window judge the same reading at the same instant, whoever last re-read it. Before
// 2026-11-19 the daemon lapsed a window past its reset as it read its store, and the rule did not: an editor holding the
// facts it was sent judged a Codex five-hour pool at 100% spent, "back at 12:00", at 12:05, while the daemon judged the
// same account ready with 60% left, until something made the editor read the accounts again.

// Codex reports a model as unavailable (model_usage.available=false) only while the denial stands.
// Its synthetic 100% is not measured spend. The next whole reading can lift it before the stated reset.
export const isModelEntitlement = (window: UsageWindow): boolean => window.id.startsWith("entitlement:");

// Whether a reading of this window can still be true. A published reset instant is the authority; with none, the
// window's stated length is, since a window read as empty says nothing about the window that opened after it. A window
// whose length nothing states keeps the old rule: only its reset instant can retire it.
export const windowLive = (window: UsageWindow, measuredAt: number, now: number): boolean => {
    // Older snapshots carried denials forward as missing meters.
    if (window.missingSince !== undefined && isModelEntitlement(window)) {
        return false;
    }
    if (window.resetsAt !== undefined) {
        return window.resetsAt * 1000 > now;
    }
    const period = windowPeriod(window);
    return period === undefined || measuredAt + period.seconds * 1000 > now;
};

// A window whose reading belongs to a window that has since closed: still the account's window, at the floor any new
// window starts from, and marked with when the old window closed so a surface can say it has not been re-read since.
const lapsedWindow = (window: UsageWindow, measuredAt: number): UsageWindow => {
    const { resetsAt, runsOutAt: _runsOutAt, rounded: _rounded, utilization: _utilization, ...pool } = window;
    // Only reached for a window windowLive retired, so with no published reset its length is known.
    const closedAt = resetsAt ?? Math.floor((measuredAt + (windowPeriod(window)?.seconds ?? 0) * 1000) / 1000);
    return { ...pool, utilization: 0, lapsedAt: closedAt };
};

/**
 * What a reading says about each of the account's windows now. A window past its reset is kept rather than dropped, as
 * a lapsed window (lapsedWindow): dropping it made a reading whose re-reads were failing lose its five-hour row within
 * hours while the weekly rows stayed, a partial card that reads as complete. The floor of 0 is what dropping it already
 * meant to every verdict (an absent window binds nothing). A reading with no window still current says nothing about
 * now and reads as unmeasured. Plan restrictions and a known free tier still apply when every window has lapsed.
 * A window the provider stopped reporting (`missingSince`) is dropped once its window closes. Returns the same
 * reading when nothing has lapsed, so a surface comparing readings by identity sees no change.
 */
export const usageAt = (usage: AccountUsage | undefined, now: number): AccountUsage | undefined => {
    if (usage === undefined) {
        return undefined;
    }
    const live = (window: UsageWindow): boolean => window.lapsedAt === undefined && windowLive(window, usage.measuredAt, now);
    if (!windowsOf(usage).some(live)) {
        const restricted = (usage.unavailableModels ?? "none") !== "none" || (usage.disabledModels?.length ?? 0) > 0;
        if (!restricted && usage.freeTier !== true) {
            return undefined;
        }
        return usage.groups.length === 0 ? usage : { ...usage, groups: [] };
    }
    return mapWindows(usage, (window) => {
        if (window.lapsedAt !== undefined || live(window)) {
            return window;
        }
        return window.missingSince === undefined && !isModelEntitlement(window) ? lapsedWindow(window, usage.measuredAt) : undefined;
    });
};

/** One account's facts with its reading as it stands at `now` (usageAt): what every verdict judges. */
export const factsAt = <T extends { readonly usage?: AccountUsage | undefined }>(facts: T, now: number): T => {
    if (facts.usage === undefined) {
        return facts;
    }
    const usage = usageAt(facts.usage, now);
    if (usage === facts.usage) {
        return facts;
    }
    // An absent reading is spelled as `usage: undefined`, which every reader of the facts treats as not measured.
    return { ...facts, usage };
};

/**
 * The soonest instant after `now` at which a reading changes by the clock alone: a current window's reset, or the end of
 * the length a window with no published reset is trusted for. Epoch ms; undefined where nothing in it is due to lapse.
 */
export const usageLapsesAt = (usage: AccountUsage | undefined, now: number): number | undefined => {
    if (usage === undefined) {
        return undefined;
    }
    const ends = windowsOf(usage).flatMap((window) => {
        if (window.lapsedAt !== undefined) {
            return [];
        }
        const period = windowPeriod(window);
        const at = window.resetsAt !== undefined ? window.resetsAt * 1000 : period === undefined ? undefined : usage.measuredAt + period.seconds * 1000;
        return at !== undefined && at > now ? [at] : [];
    });
    return ends.length === 0 ? undefined : Math.min(...ends);
};
