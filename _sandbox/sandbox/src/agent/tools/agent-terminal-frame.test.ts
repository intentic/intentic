import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import { type HarnessRequest, runAgent } from "../run/harness/claude-code-runner.js";
import type { QueryFn } from "../run/harness/claude-code-stream.js";
import * as fsOriginal from "node:fs";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";

// One fleet's actors, and the cards a turn here parks in them.
const actors = memoryFleet().conversations;
const cards = parkedCards(actors);

// Stands in for the installed CLI's preset, so a turn here never spawns one to read it.
jest.doMock("../prompt/preset-prompt.js", () => ({
    presetSystemPrompt: async () => ({ text: "For actions that are hard to reverse, confirm first.", version: "2.1.0" }),
}));

// Force the tmux gate ON. In CI the wrapper is absent so tmuxRunEnabled() is false and no `terminal` frame is
// emitted (agent.test.ts covers that gated-off path); here we stub existsSync true FOR THE WRAPPER'S PATH ONLY
// (keeping the rest of node:fs, and honest answers for every other path) plus the opt-in env so the on-path
// emit is exercised. Only the gate's own path is lied about because everything else in this test's import
// graph deserves the truth: version.ts finds its package.json by walking up with existsSync, and an
// always-true stub stops that walk at src/ and fails the whole suite on a module far from the tmux gate.
jest.doMock("node:fs", async () => {
    // Bun rewires the imported namespace when installing the mock; capture the original functions first.
    const actual = { ...fsOriginal };
    return {
        ...actual,
        existsSync: (path: import("node:fs").PathLike) => (String(path).includes("tmux") ? true : actual.existsSync(path)),
    };
});

afterEach(() => unstubAllEnvs());

const fakeQuery = (...messages: unknown[]): QueryFn =>
    async function* () {
        for (const message of messages) {
            yield message as SDKMessage;
        }
    };

const collect = async (queryFn: QueryFn): Promise<AgentEvent[]> => {
    const events: AgentEvent[] = [];
    const request: HarnessRequest = {
        execution: unstubbed("execution", {}),
        spec: { prompt: "run ls", cwd: WORKSPACE_ROOT },
        policy: {},
        tools: {},
        credential: { kind: "container" },
        hooks: { cards },
        signal: new AbortController().signal,
    };
    for await (const event of runAgent(actors, request, queryFn)) {
        events.push(event);
    }
    return events;
};

test("under the tmux gate, the first Bash tool_use emits ONE `terminal` frame naming the agent session", async () => {
    stubEnv("INTENTIC_AGENT_TMUX", "1");
    const events = await collect(
        fakeQuery(
            {
                type: "assistant",
                session_id: "3f2a9b1c-0000",
                message: { content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "ls -la" } }] },
            },
            {
                type: "assistant",
                session_id: "3f2a9b1c-0000",
                message: { content: [{ type: "tool_use", id: "b2", name: "Bash", input: { command: "pwd" } }] },
            },
            { type: "result", subtype: "success" },
        ),
    );
    // Emitted immediately before the FIRST Bash tool frame, and not repeated for the second command.
    expect(events).toEqual([
        { kind: "session", sessionId: "3f2a9b1c-0000" },
        { kind: "terminal", session: "agent-3f2a9b1c" },
        { kind: "tool_call", id: "b1", name: "Bash", category: "execute", status: "in_progress", target: "ls -la" },
        { kind: "tool_call", id: "b2", name: "Bash", category: "execute", status: "in_progress", target: "pwd" },
        { kind: "done" },
    ]);
});

test("re-emits the terminal frame at the first Bash tool_result (session guaranteed to exist by then)", async () => {
    stubEnv("INTENTIC_AGENT_TMUX", "1");
    const events = await collect(
        fakeQuery(
            {
                type: "assistant",
                session_id: "3f2a9b1c-0000",
                message: { content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "la" } }] },
            },
            {
                type: "user",
                session_id: "3f2a9b1c-0000",
                message: { content: [{ type: "tool_result", tool_use_id: "b1", content: "not found", is_error: true }] },
            },
            { type: "result", subtype: "success" },
        ),
    );
    // Backstop for the cold-start race: a second `terminal` frame lands just before the Bash result update.
    expect(events).toEqual([
        { kind: "session", sessionId: "3f2a9b1c-0000" },
        { kind: "terminal", session: "agent-3f2a9b1c" },
        { kind: "tool_call", id: "b1", name: "Bash", category: "execute", status: "in_progress", target: "la" },
        { kind: "terminal", session: "agent-3f2a9b1c" },
        { kind: "tool_call_update", id: "b1", status: "failed", content: [{ type: "text", text: "not found" }] },
        { kind: "done" },
    ]);
});
