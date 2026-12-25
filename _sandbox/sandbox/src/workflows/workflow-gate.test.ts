import type { WorkflowRun, WorkflowStepRun } from "@intentic/sandbox-contract/schemas/workflows";
import { gateVerdictOf } from "./workflow-gate.js";

// One path reaches `fail`; every other way a run ends reaches `blocked`. A failed step, a stopped run or a deadline
// reported as `fail` would turn the gate's own outages into failed builds.

const runWith = (step: Partial<WorkflowStepRun>, pass: string[] | undefined = ["pass", "pass-with-warnings"]): WorkflowRun => ({
    runId: "r1",
    workflow: {
        id: "release-gate",
        name: "release gate",
        maxParallel: 1,
        gate: { step: "judge", field: "release", pass },
        steps: [
            {
                id: "judge",
                title: "Judge",
                prompt: "decide",
                needs: [],
                handoff: "fresh",
                output: { kind: "json", fields: [{ name: "release", type: "string", description: "pass | fail", required: true }] },
                checks: [],
                context: "fresh",
            },
        ],
    },
    repos: [{ repo: "root", base: "1111111111111111111111111111111111111111" }],
    state: "done",
    startedAt: 1,
    resumed: 0,
    steps: [{ stepId: "judge", state: "done", conversationId: "wf-r1-judge", iterations: 1, ...step }],
});

const wrote = (data: Record<string, unknown>): Partial<WorkflowStepRun> => ({ document: { done: true, reason: "judged", data } });

test.each([
    [{ release: "pass" }, undefined, "pass", "pass"],
    [{ release: "fail" }, undefined, "fail", "fail"],
    [{ release: "mostly-pass" }, undefined, "fail", "mostly-pass"],
    // `pass` is authored in a form, so a boolean or a number is compared as its string.
    [{ release: true }, ["true"], "pass", "true"],
    [{ release: 0 }, ["1"], "fail", "0"],
] as const)("a judgment of %o under %o is %s", (data, pass, outcome, value) => {
    expect(gateVerdictOf(runWith(wrote(data), pass === undefined ? undefined : [...pass]))).toMatchObject({ outcome, value, runId: "r1" });
});

test.each<[string, Partial<WorkflowStepRun>]>([
    ["failed", { state: "failed", detail: "ran out of iterations" }],
    ["was cut off by the deadline mid-turn", { state: "running" }],
    ["was skipped behind a broken one", { state: "skipped" }],
    ["was stopped", { state: "stopped" }],
    ["finished without the field", wrote({ somethingElse: "pass" })],
    ["finished with no document", {}],
])("a gate whose step %s is blocked, never failed", (_how, step) => {
    const verdict = gateVerdictOf(runWith(step));
    expect(verdict.outcome).toBe("blocked");
    expect(verdict.reason).toContain(step.detail ?? "Judge");
});
