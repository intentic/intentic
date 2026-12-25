import type { WorkflowRun, WorkflowStepRun } from "@intentic/sandbox-contract/schemas/workflows";
import { runConversations } from "./workflow-state.js";

test("a run owns the chats its steps took turns in, each once, and none a step was only named for", () => {
    const step = (state: WorkflowStepRun["state"], conversationId: string): WorkflowStepRun => ({ stepId: conversationId, state, conversationId, iterations: 0 });
    const steps = [step("done", "a"), step("done", "a"), step("failed", "b"), step("stopped", "c"), step("pending", "d"), step("skipped", "e")];
    expect(runConversations({ steps } as unknown as WorkflowRun)).toEqual(["a", "b", "c"]);
});
