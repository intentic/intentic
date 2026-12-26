import { AccountUsageWireSchema, type AccountUsage } from "../../schemas/providers/plan-limits.js";
import { allowanceGroups, byGroup, type GroupSpec, legacyUsage, legacyWindowId, mapWindows, usageEventGroups, windowById, windowId, windowsOf, withWindows } from "./index.js";

const HOUR = 3_600;
const WEEK = 7 * 86_400;
const PLAN: GroupSpec = { id: "plan", gates: "all" };
const THIRD_PARTY: GroupSpec = { id: "3p", label: "Claude and GPT models", gates: { models: ["claude", "gpt"] } };

const nesting = (usage: Pick<AccountUsage, "groups">) => windowsOf(usage).map((window) => [window.id, window.within]);

// The id joins one allowance across a provider's endpoints and across readings. 2026-12-17: Google's two endpoints named the
// weekly Gemini pool apart, and the stale copy at 100% beside the fresh one at 0% kept every Gemini model spent for days.
test("a window is named by its group, its stated length and the models it narrows to", () => {
    const gates = { models: ["claude", "gpt"] };
    expect([5 * HOUR, WEEK, 30 * 86_400, 31 * 86_400, 90 * 60].map((length) => windowId("plan", length, "all", "all"))).toEqual(["plan:5h", "plan:7d", "plan:1mo", "plan:1mo", "plan:90m"]);
    expect(windowId("plan", WEEK, { models: ["Opus"] }, "all")).toBe("plan:7d:opus");
    // The group's own scope in another order or case is no narrowing; and with no length stated, the group names it.
    expect(windowId("3p", 5 * HOUR, { models: ["GPT", "Claude"] }, gates)).toBe("3p:5h");
    expect(windowId("3p", undefined, gates, gates)).toBe("3p");
});

test("groups are listed the plan's first, then Google's own models before the ones it resells, the rest by name", () => {
    expect(["refused:x", "3p", "code-review", "gemini", "plan"].toSorted(byGroup)).toEqual(["plan", "gemini", "3p", "code-review", "refused:x"]);
});

test("a reader's windows are grouped, longest first, each within the one it spends into, and one id is one window", () => {
    const groups = allowanceGroups([
        { group: PLAN, periodSeconds: 5 * HOUR, utilization: 40 },
        { group: PLAN, periodSeconds: WEEK, gates: { models: ["Opus"] }, label: "Opus", utilization: 70 },
        { group: PLAN, periodSeconds: WEEK, utilization: 20 },
        { group: PLAN, periodSeconds: WEEK, utilization: 90 },
        { group: THIRD_PARTY, utilization: 5 },
        { group: THIRD_PARTY, periodSeconds: 5 * HOUR, utilization: 10 },
    ]);
    expect(nesting({ groups })).toEqual([
        ["plan:7d", undefined],
        ["plan:7d:opus", "plan:7d"],
        ["plan:5h", "plan:7d"],
        // A window whose length nothing states holds nothing.
        ["3p:5h", undefined],
        ["3p", undefined],
    ]);
    // The first figure for an id is the reading's: a fresh one is placed before what is carried forward.
    expect(windowById({ groups }, "plan:7d")?.utilization).toBe(20);
});

test("windows leaving and joining a reading are nested again, and an unchanged one is the very reading", () => {
    const usage: AccountUsage = {
        measuredAt: 0,
        groups: allowanceGroups([
            { group: PLAN, periodSeconds: WEEK, utilization: 20 },
            { group: PLAN, periodSeconds: 5 * HOUR, utilization: 40 },
        ]),
    };
    expect(mapWindows(usage, (window) => window)).toBe(usage);
    const alone = mapWindows(usage, (window) => (window.id === "plan:7d" ? undefined : window));
    expect(nesting(alone)).toEqual([["plan:5h", undefined]]);
    const joined = withWindows(alone, [{ group: usage.groups[0]!, window: { id: "plan:7d", utilization: 50, periodSeconds: WEEK, gates: "all" } }]);
    expect(nesting(joined)).toEqual(nesting(usage));
});

// Readings, refusals and run-outs stored before groups, and an older daemon's wire.
test("a flat pre-group reading is placed as today's readers place it, two keys of one allowance onto one window", () => {
    const usage = legacyUsage({
        measuredAt: 1,
        windows: [
            { kind: "five_hour", utilization: 12, gates: "all", rounded: true },
            { kind: "seven_day", utilization: 30, gates: "all" },
            { kind: "model:Opus", label: "Opus", utilization: 100, gates: { models: ["Opus"] } },
            { kind: "google:models:gemini", label: "Gemini models", utilization: 0, gates: { models: ["gemini"] }, periodSeconds: WEEK },
            { kind: "google:gemini-weekly", label: "Gemini Models · Weekly", utilization: 100, gates: { models: ["gemini"] }, periodSeconds: WEEK, missingSince: 1 },
            // Without `gates` a window keeps its group's own scope.
            { kind: "google:3p-weekly", label: "Claude and GPT models", utilization: 40 },
            { kind: "surface:Cowork", label: "Cowork", utilization: 80 },
            { kind: "code-review:five_hour", label: "Code review", utilization: 50 },
        ],
    });
    expect(Object.fromEntries(windowsOf(usage).map((window) => [window.id, [window.utilization, window.gates]]))).toEqual({
        "plan:7d": [30, "all"],
        "plan:7d:opus": [100, { models: ["Opus"] }],
        "plan:5h": [12, "all"],
        "gemini:7d": [0, { models: ["gemini"] }],
        "3p:7d": [40, { models: ["claude", "gpt"] }],
        "surface:cowork:7d": [80, "none"],
        "code-review:5h": [50, "none"],
    });
    expect(windowById(usage, "plan:5h")).toMatchObject({ rounded: true, within: "plan:7d" });
});

test.each([
    ["five_hour", undefined, "plan:5h"],
    ["seven_day_opus", undefined, "plan:7d:opus"],
    ["monthly", undefined, "plan:1mo"],
    ["model:Fable", "Fable", "plan:7d:fable"],
    ["google:3p-weekly", undefined, "3p:7d"],
    ["code-review:five_hour", undefined, "code-review:5h"],
])("a stored pool key %s (%s) is today's %s", (key, label, id) => {
    expect(legacyWindowId(key, label)).toBe(id);
});

test("an older daemon's flat reading crosses the wire as groups, and this build's as it is", () => {
    const older = { measuredAt: 5, windows: [{ kind: "seven_day", utilization: 30, gates: "all" }] };
    expect(nesting(AccountUsageWireSchema.parse(older))).toEqual([["plan:7d", undefined]]);
    const current: AccountUsage = { measuredAt: 5, groups: allowanceGroups([{ group: PLAN, periodSeconds: WEEK, utilization: 30 }]) };
    expect(AccountUsageWireSchema.parse(current)).toEqual(current);
    expect(usageEventGroups({ groups: current.groups })).toEqual(current.groups);
    expect(nesting({ groups: usageEventGroups({ windows: [{ kind: "five_hour", utilization: 3, gates: "all" }] }) })).toEqual([["plan:5h", undefined]]);
});
