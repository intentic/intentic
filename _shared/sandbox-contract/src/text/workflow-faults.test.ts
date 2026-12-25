import { type Workflow, WorkflowSchema, type WorkflowStep } from "../schemas/workflows.js";
import { workflowFaults, workflowRunFaults } from "./workflow-faults.js";

// Gate rules a workflow must be refused for before any run starts; unlike the graph rules, exercised by the scheduler's
// own integration tests, these have no real run to check against.

const judge = (over: Partial<WorkflowStep> = {}): WorkflowStep => ({
    id: "judge",
    title: "Judge",
    goal: "a release decision exists",
    prompt: "weigh what the steps before you found",
    needs: [],
    handoff: "fresh",
    output: { kind: "json", fields: [{ name: "release", type: "string", description: "pass | fail", required: true }] },
    checks: [],
    context: "fresh",
    ...over,
});

const gated = (over: Partial<Workflow> = {}): Workflow => ({
    id: "release-gate",
    name: "release gate",
    steps: [judge()],
    maxParallel: 1,
    gate: { step: "judge", field: "release", pass: ["pass"] },
    ...over,
});

test("a well-formed gate is no fault at all", () => {
    expect(workflowFaults(gated())).toEqual([]);
});

test("duplicate output field names are one fault at both authoring and schema boundaries", () => {
    const duplicate = gated({
        steps: [
            judge({
                output: {
                    kind: "json",
                    fields: [
                        { name: "release", type: "string", description: "pass | fail", required: true },
                        { name: "release", type: "boolean", description: "whether to release", required: true },
                    ],
                },
            }),
        ],
    });

    expect(workflowFaults(duplicate)).toContain(`"Judge" declares the output field "release" more than once; field names must be unique.`);
    expect(WorkflowSchema.safeParse(duplicate).success).toBe(false);
});

const releaseField = (over: object) => [
    judge({ output: { kind: "json", fields: [{ name: "release", type: "string", description: "pass | fail", required: true, ...over }] } }),
];

test.each<[string, Partial<Workflow>, RegExp]>([
    ["a step the workflow does not have", { gate: { step: "nope", field: "release", pass: ["pass"] } }, /"nope", which is not a step/],
    ["a step that declares no output fields", { steps: [judge({ output: { kind: "claim" } })] }, /declares no output fields/],
    ["a field the step does not declare", { gate: { step: "judge", field: "shipit", pass: ["pass"] } }, /"shipit", which "Judge" does not declare/],
    ["a list field", { steps: releaseField({ type: "string[]" }) }, /which is a list/],
    ["an optional field", { steps: releaseField({ required: false }) }, /declares optional/],
])("a gate on %s is refused", (_what, over, fault) => {
    expect(workflowFaults(gated(over))).toEqual([expect.stringMatching(fault)]);
});

test("running an inheriting design with no request is refused", () => {
    const inheriting = gated({ steps: [judge({ goal: undefined, prompt: undefined })] });
    expect(workflowRunFaults(inheriting, undefined)).toHaveLength(1);
    expect(workflowRunFaults(inheriting, undefined)[0]).toContain(`"Judge"`);
    // Whitespace-only requests come from the gate's webhook body, which isn't trimmed like the composer.
    expect(workflowRunFaults(inheriting, "   \n ")).toHaveLength(1);
});

test("a step that declares only one of the two still needs a request", () => {
    expect(workflowRunFaults(gated({ steps: [judge({ goal: undefined })] }), undefined)).toHaveLength(1);
    expect(workflowRunFaults(gated({ steps: [judge({ prompt: undefined })] }), undefined)).toHaveLength(1);
});

test("a design that declares everything runs with no request at all", () => {
    expect(workflowRunFaults(gated(), undefined)).toEqual([]);
});
