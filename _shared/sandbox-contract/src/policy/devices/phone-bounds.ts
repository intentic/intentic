import type { PhoneAgentBounds, PhoneApps, PhoneException, PhoneRule } from "../../schemas/phone-rules.js";

// WHAT AN AGENT MAY CHANGE ON A PHONE BY ITSELF, pure and shared: the daemon decides on it and the page explains with it.

export const appsMatch = (apps: PhoneApps, name: string): boolean => ("only" in apps ? apps.only.includes(name) : !apps.except.includes(name));

const names = (list: readonly string[]): string => [...new Set(list)].sort().join("\n");
export const sameApps = (left: PhoneApps, right: PhoneApps): boolean =>
    "only" in left ? "only" in right && names(left.only) === names(right.only) : "except" in right && names(left.except) === names(right.except);

const sameDays = (left: readonly number[] | undefined, right: readonly number[] | undefined): boolean =>
    names((left ?? [0, 1, 2, 3, 4, 5, 6]).map(String)) === names((right ?? [0, 1, 2, 3, 4, 5, 6]).map(String));

const STRENGTH = { report: 0, remind: 1, stop: 2 } as const;

/**
 * Whether `after` holds everything `before` held, as far as can be said without weighing one rule against another: the
 * same kind over the same apps and days, no weaker an act, no more minutes, no shorter a rest, the same hours. Anything
 * that cannot be told apart from loosening is loosening.
 */
export const tightensRule = (before: PhoneRule, after: PhoneRule): boolean => {
    if (before.kind !== after.kind || !sameApps(before.apps, after.apps) || STRENGTH[after.act] < STRENGTH[before.act] || (before.enabled && !after.enabled)) {
        return false;
    }
    if (before.kind === "limit" && after.kind === "limit") {
        return after.minutes <= before.minutes && sameDays(before.days, after.days);
    }
    if (before.kind === "streak" && after.kind === "streak") {
        return after.minutes <= before.minutes && after.rest >= before.rest;
    }
    if (before.kind === "hours" && after.kind === "hours") {
        return before.from === after.from && before.to === after.to && sameDays(before.days, after.days);
    }
    return true;
};

/** Whether a list of rules holds everything the one before it held: every rule kept or tightened, others only added. */
export const tightensRules = (before: readonly PhoneRule[], after: readonly PhoneRule[]): boolean =>
    before.every((rule) => {
        const next = after.find((candidate) => candidate.id === rule.id);
        return next !== undefined && tightensRule(rule, next);
    });

/** Minutes of exceptions an agent gave since a moment, which is what its daily bound is held against. */
export const minutesGiven = (exceptions: readonly PhoneException[], since: number): number =>
    exceptions.reduce((total, one) => (one.by === "agent" && one.from >= since ? total + Math.ceil((one.until - one.from) / 60_000) : total), 0);

/** Whether an agent may give this many minutes now without the manager. */
export const withinBounds = (bounds: PhoneAgentBounds, given: number, minutes: number): boolean => minutes > 0 && given + minutes <= bounds.minutesPerDay;

/** Whether two lists, both read through the contract's schema, say the same rules in the same order. */
export const sameRules = (left: readonly PhoneRule[], right: readonly PhoneRule[]): boolean => JSON.stringify(left) === JSON.stringify(right);
