import { type Baseline, type Budget, decide, recordingRefusal } from "./baseline.js";
import { BROWSER_BUDGETS } from "./browser/browser-budgets.js";
import { SCENARIOS } from "./browser/scenarios.js";
import { SANDBOX_BUDGETS } from "./sandbox/sandbox-budgets.js";
import { SANDBOX_SCENARIOS } from "./sandbox/sandbox-scenarios.js";

const baseline: Baseline = { host: { node: "v24", cpu: "a" }, scenarios: { idle: { renders: 0 }, walk: { instructions: 1000, layouts: 4 } } };
const budget = (max: number, over: Partial<Budget> = {}): Budget => ({ name: "layouts per walk", claim: "a walk lays out little", reads: ["walk"], value: (measured) => measured["walk"]!["layouts"]!, max, ...over });
const decided = (measured: Baseline["scenarios"], over: Partial<Parameters<typeof decide>[1]> = {}) =>
    decide(baseline, { path: "b.json", host: baseline.host, tolerance: () => 0.005, budgets: [], update: false, complete: true, binding: ["node"], rerecord: "perf record", measured, ...over });
// The report's rows, as [scenario.metric, verdict].
const verdicts = (text: string) =>
    text
        .split("\n\n")[0]!
        .split("\n")
        .slice(1)
        .map((line) => line.split(/\s+/u))
        .map((cells) => [`${cells[0]}.${cells[1]}`, cells.at(-1)]);

describe("a run against its baseline", () => {
    it("names every count that moved, appeared or went, and passes: a baseline is a report", () => {
        const decision = decided({ idle: { renders: 3 }, walk: { instructions: 1004, styles: 2 }, fresh: { layouts: 1 } });
        expect(verdicts(decision.text)).toEqual([
            ["fresh.layouts", "new"],
            ["idle.renders", "regressed"],
            ["walk.instructions", "within"],
            ["walk.layouts", "gone"],
            ["walk.styles", "new"],
        ]);
        expect(decision.ok).toBe(true);
        expect(decision.text).toContain("4 counts moved from b.json");
    });

    it("says nothing of a scenario a filtered run left out", () => {
        const { text } = decided({ idle: { renders: 0 } }, { complete: false });
        expect(verdicts(text)).toEqual([["idle.renders", "same"]]);
        expect(text).toContain("1 counts match b.json");
    });

    it("is not read under another runtime, and says so under another host", () => {
        expect(decided(baseline.scenarios, { host: { node: "v25", cpu: "a" } }).text).toContain("not compared: the baseline was recorded under a different node");
        expect(decided(baseline.scenarios, { host: { node: "v24", cpu: "b" } }).text).toContain("counts match");
    });

    it("re-records what was measured, keeping what a filtered run did not measure", () => {
        const measured = { walk: { layouts: 9 } };
        expect(decided(measured, { update: true, complete: false }).record?.scenarios).toEqual({ idle: { renders: 0 }, walk: { layouts: 9 } });
        expect(decided(measured, { update: true }).record?.scenarios).toEqual(measured);
        expect(decided(measured).record).toBeUndefined();
    });
});

describe("a budget", () => {
    it.each<[what: string, budget: Budget, ok: boolean]>([
        ["at its limit holds", budget(4), true],
        ["past it fails", budget(3), false],
        ["that reads no number fails", budget(9, { value: () => Number.NaN }), false],
        ["whose scenario was not measured is left unjudged", budget(0, { reads: ["elsewhere"] }), true],
    ])("%s, on any host", (_what, one, ok) => {
        expect(decided(baseline.scenarios, { budgets: [one] }).ok).toBe(ok);
        expect(decided(baseline.scenarios, { budgets: [one], host: { node: "v25" } }).ok).toBe(ok);
    });

    it.each<[what: string, max: number, today: number, trial: boolean, ok: boolean, says: string]>([
        ["not reached yet passes while it is no worse than it was", 3, 5, false, true, "~ layouts per walk: 4, not yet 3 (may be 5 until then)"],
        ["not reached yet fails once it is worse than it was", 1, 3, false, false, "✗ layouts per walk: 4 > 3"],
        ["reached fails until its budget says so", 4, 9, false, false, "take `unmet` off it"],
        ["reached with switched-off code on is no budget to change", 4, 9, true, true, "✓ layouts per walk: 4 ≤ 4"],
    ])("whose goal is %s", (_what, max, today, trial, ok, says) => {
        const decision = decided(baseline.scenarios, { budgets: [budget(max, { unmet: { today, because: "slow" } })], trial });
        expect(decision.ok).toBe(ok);
        expect(decision.text).toContain(says);
    });

    it.each<[track: string, scenarios: readonly { readonly name: string }[], budgets: readonly Budget[]]>([
        ["browser", SCENARIOS, BROWSER_BUDGETS],
        ["sandbox", SANDBOX_SCENARIOS, SANDBOX_BUDGETS],
    ])("of the %s names scenarios that exist, or it would never be judged", (_track, scenarios, budgets) => {
        const names = new Set(scenarios.map((scenario) => scenario.name));
        expect(budgets.flatMap((one) => one.reads).filter((name) => !names.has(name))).toEqual([]);
    });
});

it("recording is refused anywhere but the record workflow", () => {
    const at = (file: string) => recordingRefusal({ GITHUB_WORKFLOW_REF: `intentic/intentic/.github/workflows/${file}@refs/heads/main` }, "perf record");
    expect(recordingRefusal({}, "perf record")).toContain("only the record workflow");
    expect(at("ci.yml")).toContain("only the record workflow");
    expect(at("perf-record.yml")).toBeUndefined();
});
