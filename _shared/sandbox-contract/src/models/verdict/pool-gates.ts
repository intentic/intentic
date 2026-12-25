import type { AccountUsage, UsageWindow } from "../../schemas/providers/plan-limits.js";
import { periodToken } from "../allowances/ids.js";
import { windowsOf } from "../allowances/walk.js";
import { gatesModel, type ModelRef, nameMatches, wordsOf } from "../allowances/scope.js";

// Single reading of which of an account's windows gate a given model (or, with none named, the account's tightest),
// shared by the daemon's picker/refusal logic and the browser's rings and rail. A turn spends every window whose gates
// name its model, in every group and at every depth. A window gated `none` is excluded from the no-model case: visible
// to the account, never a gate on a turn.

export { gatesModel, type ModelRef, nameMatches, runOfWords, sameGates, wordsOf } from "../allowances/scope.js";

// 100 = exhaustion (the call will be refused). The one spent line: the daemon's pickers and every surface read it, and
// anything short of it still has room.
export const SPENT_UTILIZATION = 100;

// Whether a reading proves its window empty. A window read at the line by a provider that rounds to whole percents
// (`rounded`) does not: Anthropic reports 99.5% as 100 and keeps serving turns on it, so treating that as spent strands
// the last of an allowance (and turns a plain send into one scheduled for the reset). Such a window is at the line, with
// no room to rank by; only the provider's refusal (pinnedFull) proves it empty.
export const provenFull = (window: UsageWindow): boolean => window.utilization >= SPENT_UTILIZATION && window.rounded !== true;

// A window a standing limit refusal shows full: at the line, and proven so whatever the provider's rounding.
export const pinnedFull = (window: UsageWindow): UsageWindow => {
    const { rounded: _rounded, ...pool } = window;
    return { ...pool, utilization: Math.max(window.utilization, SPENT_UTILIZATION) };
};

// Served models no window in `windows` gates: what a reading cannot say anything about. A window gated `none` covers
// nothing, and one gated `all` covers every model.
export const uncoveredModels = (windows: readonly UsageWindow[], served: readonly ModelRef[]): string[] =>
    served.filter((model) => !windows.some((window) => gatesModel(window.gates, model))).map((model) => model.id);

// Windows that gate this model, or, with no model given, every window that gates anything.
export const gatingWindows = (usage: AccountUsage | undefined, model?: ModelRef): readonly UsageWindow[] =>
    windowsOf(usage).filter((window) => (model === undefined ? window.gates !== "none" : gatesModel(window.gates, model)));

const tighter = (candidate: UsageWindow, current: UsageWindow): boolean => {
    if (candidate.utilization !== current.utilization) {
        return candidate.utilization > current.utilization;
    }
    // Equal utilization at or past the spent line keeps the outer/longer window first (groups are longest-first); below
    // it, prefer the shorter/sooner window so an idle reading does not stamp or pin a week when a 5-hour window applies.
    if (candidate.utilization >= SPENT_UTILIZATION) {
        return false;
    }
    const candidateSpan = candidate.periodSeconds ?? Number.POSITIVE_INFINITY;
    const currentSpan = current.periodSeconds ?? Number.POSITIVE_INFINITY;
    if (candidateSpan !== currentSpan) {
        return candidateSpan < currentSpan;
    }
    if ((candidate.gates !== "all") !== (current.gates !== "all")) {
        return candidate.gates !== "all";
    }
    const candidateReset = candidate.resetsAt ?? Number.POSITIVE_INFINITY;
    const currentReset = current.resetsAt ?? Number.POSITIVE_INFINITY;
    return candidateReset < currentReset;
};

const fullest = (windows: readonly UsageWindow[]): UsageWindow | undefined =>
    windows.reduce<UsageWindow | undefined>((worst, window) => (worst === undefined || tighter(window, worst) ? window : worst), undefined);

/**
 * The window a pool named by its length is: the fullest that long among those this model spends, else the fullest whose
 * length nothing states, since that may be it. Undefined where every window states another length: the reading does not
 * measure the pool, and says nothing of it.
 */
export const windowOfPeriod = (usage: AccountUsage | undefined, periodSeconds: number, model?: ModelRef): UsageWindow | undefined => {
    const windows = gatingWindows(usage, model);
    const token = periodToken(periodSeconds);
    return (
        fullest(windows.filter((window) => window.periodSeconds !== undefined && periodToken(window.periodSeconds) === token)) ??
        fullest(windows.filter((window) => window.periodSeconds === undefined))
    );
};

// The window that gates the next turn: the fullest of the windows this model spends. Undefined means nothing gates it
// (or nothing was measured) — distinct from a measured 0%.
export const bindingWindow = (usage: AccountUsage | undefined, model?: ModelRef): UsageWindow | undefined => fullest(gatingWindows(usage, model));

/**
 * Whether a turn answered on `served` proves `other` had room on this account too: every window `other` spends gates
 * `served` as well, so the answer went through each of them. False where nothing is read, and where `other` spends a
 * window of its own (Claude's Opus slice, a model the plan has no entitlement to), which another model's answer says
 * nothing about. Codex meters every model from one allowance, so a Luna turn going through proves Sol's allowance open.
 */
export const answerCovers = (usage: AccountUsage | undefined, served: ModelRef, other: ModelRef): boolean => {
    const pools = gatingWindows(usage, other);
    return pools.length > 0 && pools.every((window) => gatesModel(window.gates, served));
};

// The model's own metered window, by most specific name match; distinct from bindingWindow, which may answer with an
// all-models window. Two matches tied in specificity return undefined rather than guess.
export const scopedWindow = (usage: AccountUsage | undefined, model: ModelRef): UsageWindow | undefined => {
    const matched = windowsOf(usage)
        .flatMap((window) => {
            if (window.gates === "all" || window.gates === "none") {
                return [];
            }
            const specificity = Math.max(0, ...window.gates.models.filter((name) => nameMatches(name, model)).map((name) => wordsOf(name).length));
            return specificity === 0 ? [] : [{ window, specificity }];
        })
        .toSorted((left, right) => right.specificity - left.specificity);
    const best = matched[0];
    if (best === undefined || matched[1]?.specificity === best.specificity) {
        return undefined;
    }
    return best.window;
};
