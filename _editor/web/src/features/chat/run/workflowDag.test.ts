import "@intentic/testing/dom";
import type { WorkflowRun, WorkflowStep, WorkflowStepRun } from "@intentic/sandbox-contract/schemas/workflows";
import { workflowDag } from "./workflowDag";

// The chat's picture of a run: what the edges say about handoff and stalls, and which run each node stands for.
const step = (id: string, over: Partial<WorkflowStep> = {}): WorkflowStep => ({
    id,
    title: id,
    prompt: `do ${id}`,
    needs: [],
    handoff: `fresh`,
    output: { kind: `claim` },
    checks: [],
    context: `fresh`,
    ...over,
});
const drawn = (steps: WorkflowStep[], states: Record<string, WorkflowStepRun["state"]>) => {
    const workflow = { id: `wf`, name: `a workflow`, steps, maxParallel: 2 };
    const run: WorkflowRun = {
        runId: `r1`,
        workflow,
        repos: [],
        state: `running`,
        startedAt: 0,
        resumed: 0,
        steps: Object.entries(states).map(([stepId, state]) => ({
            stepId,
            state,
            conversationId: `wf-r1-${stepId}`,
            iterations: 0,
        })),
    };
    return workflowDag(workflow, run);
};

test(`draws a handoff solid when it goes on in the session, dims it past a failed step, and skips a need nothing answers`, () => {
    const steps = [step(`a`), step(`b`, { needs: [`a`], handoff: `continue` }), step(`c`, { needs: [`b`, `gone`, `c`] })];
    const { nodes, edges } = drawn(steps, { a: `done`, b: `failed`, c: `skipped` });
    expect(edges.map(({ from, to, dashed, dimmed }) => ({ from, to, dashed, dimmed }))).toEqual([
        { from: `a`, to: `b`, dashed: false, dimmed: false },
        { from: `b`, to: `c`, dashed: true, dimmed: true },
    ]);
    expect(nodes.map(({ id, data }) => [id, data.index, data.run?.state])).toEqual([
        [`a`, 1, `done`],
        [`b`, 2, `failed`],
        [`c`, 3, `skipped`],
    ]);
});
