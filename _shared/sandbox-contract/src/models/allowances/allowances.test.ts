import { AccountUsageWireSchema, type AccountUsage, type AllowanceGroup } from "../../schemas/providers/plan-limits.js";
import {
    allowanceGroups,
    byGroup,
    type GroupSpec,
    legacyUsage,
    legacyWindowId,
    mapWindows,
    periodToken,
    usageEventGroups,
    windowById,
    windowDepth,
    windowId,
    windowsAbove,
    windowsOf,
    withWindows,
} from "./index.js";

const HOUR = 3_600;
const WEEK = 7 * 86_400;
const PLAN: GroupSpec = { id: "plan", gates: "all" };
const THIRD_PARTY: GroupSpec = { id: "3p", label: "Claude and GPT models", gates: { models: ["claude", "gpt"] } };

const group = (groups: readonly AllowanceGroup[], id: string): AllowanceGroup => {
    const found = groups.find((entry) => entry.id === id);
    if (found === undefined) {
        throw new Error(`no group ${id}`);
    }
    return found;
};

test("a window is named by its group, its stated length and the models it narrows to", () => {
    expect(periodToken(5 * HOUR)).toBe("5h");
    expect(periodToken(WEEK)).toBe("7d");
    expect(periodToken(30 * 86_400)).toBe("1mo");
    expect(periodToken(31 * 86_400)).toBe("1mo");
    expect(periodToken(90 * 60)).toBe("90m");
    expect(windowId("plan", WEEK, "all", "all")).toBe("plan:7d");
    expect(windowId("plan", WEEK, { models: ["Opus"] }, "all")).toBe("plan:7d:opus");
    expect(windowId("3p", 5 * HOUR, THIRD_PARTY.gates, THIRD_PARTY.gates)).toBe("3p:5h");
    expect(windowId("3p", 5 * HOUR, { models: ["GPT", "Claude"] }, THIRD_PARTY.gates)).toBe("3p:5h");
    // Nothing states its length: the group names it.
    expect(windowId("gemini", undefined, { models: ["gemini"] }, { models: ["gemini"] })).toBe("gemini");
});

test("groups are listed the plan's first, then Google's own models before the ones it resells, the rest by name", () => {
    expect(["refused:x", "3p", "code-review", "gemini", "plan"].toSorted(byGroup)).toEqual(["plan", "gemini", "3p", "code-review", "refused:x"]);
});

test("a reader's windows are grouped, ordered longest first, and each sits within the window it spends into", () => {
    const groups = allowanceGroups([
        { group: PLAN, periodSeconds: 5 * HOUR, utilization: 40 },
        { group: PLAN, periodSeconds: WEEK, gates: { models: ["Opus"] }, label: "Opus", utilization: 70 },
        { group: PLAN, periodSeconds: WEEK, utilization: 20 },
        { group: THIRD_PARTY, periodSeconds: 5 * HOUR, utilization: 10 },
        { group: THIRD_PARTY, periodSeconds: WEEK, utilization: 5 },
    ]);
    expect(groups.map((entry) => entry.id)).toEqual(["plan", "3p"]);
    const plan = group(groups, "plan");
    expect(plan.windows.map((window) => [window.id, window.within])).toEqual([
        ["plan:7d", undefined],
        ["plan:7d:opus", "plan:7d"],
        ["plan:5h", "plan:7d"],
    ]);
    expect(group(groups, "3p").windows.map((window) => [window.id, window.within])).toEqual([
        ["3p:7d", undefined],
        ["3p:5h", "3p:7d"],
    ]);
    // A Google week never holds the other family's five hours, however both read: nesting stays inside a group.
    expect(group(groups, "3p").windows.every((window) => window.gates !== "all")).toBe(true);
});

test("a window whose length nothing states sits at the top of its group and holds nothing", () => {
    const groups = allowanceGroups([
        { group: THIRD_PARTY, utilization: 30 },
        { group: THIRD_PARTY, periodSeconds: 5 * HOUR, utilization: 10 },
    ]);
    expect(group(groups, "3p").windows.map((window) => [window.id, window.within])).toEqual([
        ["3p:5h", undefined],
        ["3p", undefined],
    ]);
});

test("one id is one window: a second figure for it is dropped, not added", () => {
    const groups = allowanceGroups([
        { group: PLAN, periodSeconds: WEEK, utilization: 20 },
        { group: PLAN, periodSeconds: WEEK, utilization: 90 },
    ]);
    expect(windowsOf({ groups }).map((window) => window.utilization)).toEqual([20]);
});

test("walking a reading: depth, the windows above, changes in place and windows joining a group", () => {
    const usage: AccountUsage = {
        measuredAt: 0,
        groups: allowanceGroups([
            { group: PLAN, periodSeconds: WEEK, utilization: 20 },
            { group: PLAN, periodSeconds: 5 * HOUR, utilization: 40 },
        ]),
    };
    const plan = group(usage.groups, "plan");
    const session = windowById(usage, "plan:5h");
    expect(session === undefined ? undefined : windowDepth(plan, session)).toBe(1);
    expect(session === undefined ? [] : windowsAbove(plan, session).map((window) => window.id)).toEqual(["plan:7d"]);
    // Nothing changed: the very reading.
    expect(mapWindows(usage, (window) => window)).toBe(usage);
    // The week dropped: the session is at the top now.
    const alone = mapWindows(usage, (window) => (window.id === "plan:7d" ? undefined : window));
    expect(windowsOf(alone).map((window) => [window.id, window.within])).toEqual([["plan:5h", undefined]]);
    const joined = withWindows(alone, [{ group: plan, window: { id: "plan:7d", utilization: 50, periodSeconds: WEEK, gates: "all" } }]);
    expect(windowsOf(joined).map((window) => [window.id, window.within])).toEqual([
        ["plan:7d", undefined],
        ["plan:5h", "plan:7d"],
    ]);
});

test("a flat pre-group reading is placed as today's readers place it", () => {
    const usage = legacyUsage({
        measuredAt: 1,
        windows: [
            { kind: "five_hour", utilization: 12, gates: "all", rounded: true },
            { kind: "seven_day", utilization: 30, gates: "all" },
            { kind: "model:Opus", label: "Opus", utilization: 100, gates: { models: ["Opus"] } },
            { kind: "surface:Cowork", label: "Cowork", utilization: 99, gates: "none" },
            { kind: "google:3p-weekly", label: "Claude and GPT models", utilization: 27, gates: { models: ["claude", "gpt"] }, periodSeconds: WEEK },
            { kind: "google:models:gemini", label: "Gemini models", utilization: 50, gates: { models: ["gemini"] }, periodSeconds: WEEK },
        ],
    });
    expect(usage.groups.map((entry) => entry.id)).toEqual(["plan", "surface:cowork", "3p", "gemini"]);
    expect(windowsOf(usage).map((window) => [window.id, window.within])).toEqual([
        ["plan:7d", undefined],
        ["plan:7d:opus", "plan:7d"],
        ["plan:5h", "plan:7d"],
        ["surface:cowork:7d", undefined],
        ["3p:7d", undefined],
        ["gemini:7d", undefined],
    ]);
    expect(windowById(usage, "plan:5h")?.rounded).toBe(true);

    // A flat reading without `gates` keeps the group's own scope (`3p`, `gemini`, `surface`, `code-review`).
    const unscoped = legacyUsage({
        measuredAt: 1,
        windows: [
            { kind: "google:3p-weekly", label: "Claude and GPT models", utilization: 40 },
            { kind: "surface:Cowork", label: "Cowork", utilization: 80 },
            { kind: "code-review:five_hour", label: "Code review", utilization: 50 },
        ],
    });
    expect(windowsOf(unscoped).map((window) => [window.id, window.gates])).toEqual([
        ["3p:7d", { models: ["claude", "gpt"] }],
        ["surface:cowork:7d", "none"],
        ["code-review:5h", "none"],
    ]);
});

test("a pool key a stored refusal, run-out or burn rate names maps to today's window id", () => {
    expect(legacyWindowId("five_hour")).toBe("plan:5h");
    expect(legacyWindowId("seven_day")).toBe("plan:7d");
    expect(legacyWindowId("monthly")).toBe("plan:1mo");
    expect(legacyWindowId("seven_day_opus")).toBe("plan:7d:opus");
    expect(legacyWindowId("model:Fable", "Fable")).toBe("plan:7d:fable");
    expect(legacyWindowId("google:3p-weekly")).toBe("3p:7d");
    expect(legacyWindowId("google:3p-5h")).toBe("3p:5h");
    expect(legacyWindowId("code-review:five_hour")).toBe("code-review:5h");
});

test("an older daemon's flat reading crosses the wire as groups, and this build's as it is", () => {
    const older = { measuredAt: 5, windows: [{ kind: "seven_day", utilization: 30, gates: "all" }] };
    expect(windowsOf(AccountUsageWireSchema.parse(older)).map((window) => window.id)).toEqual(["plan:7d"]);
    const current: AccountUsage = { measuredAt: 5, groups: allowanceGroups([{ group: PLAN, periodSeconds: WEEK, utilization: 30 }]) };
    expect(AccountUsageWireSchema.parse(current)).toEqual(current);
    expect(usageEventGroups({ groups: current.groups })).toEqual(current.groups);
    expect(usageEventGroups({ windows: [{ kind: "five_hour", utilization: 3, gates: "all" }] }).map((entry) => entry.windows[0]?.id)).toEqual(["plan:5h"]);
});
