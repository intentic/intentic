import type { WindowGates } from "../../schemas/providers/allowances.js";
import { sameGates } from "./scope.js";

// How a window and its group are named, the same way by every reader and by the converter of older readings: an id is
// what a refusal pins, what a run-out and a learned burn rate are filed under, what lanes are summed by across accounts,
// and what a later reading is matched against. Two readers naming one window two ways is how one allowance was drawn
// twice (Google's summary and its per-model view, 2026-11-22), so an id is built here, from the group, the window's
// stated length and the models it narrows to, never from an endpoint's own key.

/** The group of an allowance every model on the plan spends: Claude's, ChatGPT's, Kimi's. */
export const PLAN_GROUP = "plan";
/** Google's families, metered apart. */
export const GOOGLE_THIRD_PARTY_GROUP = "3p";
export const GOOGLE_GEMINI_GROUP = "gemini";

// The groups every surface lists first, in this order: the plan's whole allowance, then Google's own models before the
// ones it resells.
const LEADING_GROUPS: readonly string[] = [PLAN_GROUP, GOOGLE_GEMINI_GROUP, GOOGLE_THIRD_PARTY_GROUP];
const groupPlace = (id: string): number => (LEADING_GROUPS.includes(id) ? LEADING_GROUPS.indexOf(id) : LEADING_GROUPS.length);

/**
 * The order allowance groups are listed in, by id, the same on every surface and every reading. Never the order a
 * provider's answer named them, nor how full each is: Google's summary leaves a family out on some accounts, so its order
 * differs from one account to the next, and sorting windows by length alone put Claude's week between Gemini's week and
 * Gemini's five hours (2026-12-24).
 */
export const byGroup = (left: string, right: string): number => groupPlace(left) - groupPlace(right) || left.localeCompare(right);

const DAY_SECONDS = 86_400;
const HOUR_SECONDS = 3_600;
// A month as the plans sell it: ChatGPT states its monthly window anywhere from 28 to 31 days, and it is one window.
const MONTH_DAYS = { least: 28, most: 31 } as const;

/** Lowercase words joined by `-`: a name as it may stand inside an id. */
export const idWords = (text: string): string =>
    text
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/gu, "-")
        .replaceAll(/^-|-$/gu, "");

/** A stated length as an id names it: `5h`, `7d`, `1mo`, else whole days, hours, minutes or seconds. */
export const periodToken = (seconds: number): string => {
    const days = seconds / DAY_SECONDS;
    if (days >= MONTH_DAYS.least && days <= MONTH_DAYS.most) {
        return "1mo";
    }
    if (Number.isInteger(days)) {
        return `${days}d`;
    }
    if (Number.isInteger(seconds / HOUR_SECONDS)) {
        return `${seconds / HOUR_SECONDS}h`;
    }
    return Number.isInteger(seconds / 60) ? `${seconds / 60}m` : `${seconds}s`;
};

// The models a window narrows its group to, as an id part; none where it gates what its group does.
const scopePart = (gates: WindowGates, groupGates: WindowGates): string | undefined => {
    if (gates === "all" || gates === "none" || sameGates(gates, groupGates)) {
        return undefined;
    }
    return gates.models.map(idWords).toSorted().join("+");
};

/**
 * A window's id: its group, its stated length, and the models it narrows to: `plan:7d`, `plan:5h`, `plan:7d:opus`,
 * `gemini:7d`. A window whose length nothing states is named by its group (and scope) alone: `gemini`.
 */
export const windowId = (group: string, periodSeconds: number | undefined, gates: WindowGates, groupGates: WindowGates): string =>
    [group, periodSeconds === undefined ? undefined : periodToken(periodSeconds), scopePart(gates, groupGates)].filter((part) => part !== undefined).join(":");
