import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { withRuntimeSubagents } from "../runtime-subagents.js";
import { listSubagentSessions, resetSubagents } from "../subagents.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";

// A subagent some runtime other than the Claude loop reports in its own frames lands on the same roster the Claude loop's do.

const actors = memoryFleet().conversations;
beforeEach(() => resetSubagents(actors));

const through = async (...frames: readonly AgentEvent[]): Promise<AgentEvent[]> => {
    async function* reported(): AsyncGenerator<AgentEvent> {
        yield* frames;
    }
    return Array.fromAsync(withRuntimeSubagents(reported(), { conversationId: "conv-r", conversations: actors, subagentsDir: undefined }));
};

test("files the subagent a delegating call reports, drops a move that moves nothing, and ends it with a verdict on its work", async () => {
    const out = await through(
        { kind: "delta", text: "delegating" },
        { kind: "subagent", id: "task-1", subagentKind: "subagent", agentType: "explore", description: "Map the reads" },
        { kind: "tool_call", id: "e1", name: "Edit", category: "edit", status: "completed", locations: [{ path: "src/a.ts" }], parentToolUseId: "task-1" },
        { kind: "subagent_update", id: "task-1", status: "running" },
        { kind: "subagent_update", id: "unknown", status: "completed" },
        { kind: "subagent_update", id: "task-1", status: "completed", summary: "Ported." },
    );
    expect(out.map((frame) => frame.kind)).toEqual(["delta", "subagent", "tool_call", "subagent_update"]);
    expect(out.at(-1)).toEqual({ kind: "subagent_update", id: "task-1", status: "completed", summary: "Ported.", verification: { state: "unproven", paths: ["src/a.ts"] } });
    expect(listSubagentSessions(actors)).toMatchObject([{ id: "task-1", conversationId: "conv-r", status: "completed", verification: { state: "unproven" } }]);
});

test("closes a subagent the runtime never ended as its turn ends, and says so", async () => {
    const out = await through({ kind: "subagent", id: "task-3", subagentKind: "subagent", description: "Still going" });
    expect(out.at(-1)).toEqual({ kind: "subagent_update", id: "task-3", status: "killed" });
    expect(listSubagentSessions(actors)).toMatchObject([{ status: "killed" }]);
});
