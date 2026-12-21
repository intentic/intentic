import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type HarnessRequest, runAgent } from "./claude-code-runner.js";
import type { QueryFn } from "./claude-code-stream.js";
import { taskStoreDir } from "../task-store.js";
import { parkedCards } from "../../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";

// One fleet's actors, and the cards a turn here parks in them.
const actors = memoryFleet().conversations;
const cards = parkedCards(actors);

// Stands in for the installed CLI's preset, so a turn here never spawns one to read it.
jest.doMock("../../prompt/preset-prompt.js", () => ({
    presetSystemPrompt: async () => ({ text: "For actions that are hard to reverse, confirm first.", version: "2.1.0" }),
}));

// A resumed turn's checklist fold must seed from the id-keyed list the previous turn left on disk (task-store.ts),
// adopted at the first frame naming the session. Integration suite: reads a real store on disk.

const SESSION = "6e296ad0-8660-428e-aa79-b014a3c61004";

// Seeds a temp workspace's task store with the given tasks, as if a previous turn had left them.
const workspaceWith = (sessionId: string, tasks: readonly { id: string; subject: string; status: string }[]): string => {
    const root = mkdtempSync(join(tmpdir(), "checklist-seed-"));
    const dir = taskStoreDir(root, sessionId);
    mkdirSync(dir, { recursive: true });
    for (const task of tasks) {
        writeFileSync(join(dir, `${task.id}.json`), JSON.stringify({ ...task, description: task.subject, blocks: [], blockedBy: [] }));
    }
    return root;
};

const fakeQuery = (...messages: unknown[]): QueryFn =>
    async function* () {
        for (const message of messages) {
            yield message as SDKMessage;
        }
    };

const collect = async (sessionStore: string, queryFn: QueryFn): Promise<AgentEvent[]> => {
    const events: AgentEvent[] = [];
    const request: HarnessRequest = {
        execution: unstubbed("execution", {}),
        spec: { prompt: "carry on", cwd: WORKSPACE_ROOT, sessionStore, sessionId: SESSION },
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

// An assistant frame tagged with the running session id, which is what the fold keys off.
const call = (id: string, name: string, input: unknown, session: string = SESSION): unknown => ({
    type: "assistant",
    session_id: session,
    message: { content: [{ type: "tool_use", id, name, input }] },
});

const todos = (events: AgentEvent[]): AgentEvent[] => events.filter((event) => event.kind === "todos");

test("a resumed turn shows the session's list from its first frame, and its updates to last turn's tasks apply", async () => {
    const root = workspaceWith(SESSION, [
        { id: "1", subject: "Plan", status: "completed" },
        { id: "2", subject: "Build", status: "in_progress" },
        { id: "3", subject: "Verify", status: "pending" },
    ]);
    const events = await collect(
        root,
        fakeQuery(call("t1", "TaskUpdate", { taskId: "2", status: "completed" }), call("t2", "TaskUpdate", { taskId: "3", status: "in_progress" }), {
            type: "result",
            subtype: "success",
        }),
    );
    expect(todos(events)).toEqual([
        {
            kind: "todos",
            items: [
                { content: "Plan", status: "completed" },
                { content: "Build", status: "in_progress" },
                { content: "Verify", status: "pending" },
            ],
        },
        {
            kind: "todos",
            items: [
                { content: "Plan", status: "completed" },
                { content: "Build", status: "completed" },
                { content: "Verify", status: "pending" },
            ],
        },
        {
            kind: "todos",
            items: [
                { content: "Plan", status: "completed" },
                { content: "Build", status: "completed" },
                { content: "Verify", status: "in_progress" },
            ],
        },
    ]);
    const kinds = events.map((event) => event.kind);
    expect(kinds.indexOf("todos")).toBe(kinds.indexOf("session") + 1);
});

test("a seed for a session the CLI did not resume is dropped, and the fold starts as empty as a first turn's", async () => {
    const root = workspaceWith(SESSION, [{ id: "1", subject: "Plan", status: "pending" }]);
    const events = await collect(
        root,
        fakeQuery(
            // Reuses task id 1 from a different session, to prove it does not fold into this one.
            call("t1", "TaskUpdate", { taskId: "1", status: "completed" }, "0f0f0f0f-fresh-session"),
            { type: "result", subtype: "success" },
        ),
    );
    expect(todos(events)).toEqual([]);
});

test("restoring a session that is immediately refused does not repeat its checklist", async () => {
    const root = workspaceWith(SESSION, [{ id: "1", subject: "Build", status: "pending" }]);
    const events = await collect(
        root,
        fakeQuery(
            { type: "system", subtype: "init", session_id: SESSION },
            { type: "assistant", session_id: SESSION, error: "rate_limit", message: { content: [] } },
        ),
    );

    expect(events).toContainEqual(expect.objectContaining({ kind: "error", code: "provider-outage", throttle: true }));
    expect(todos(events)).toEqual([]);
});

test("a resumed turn inherits its checklist when prose starts even if it never updates a task", async () => {
    const root = workspaceWith(SESSION, [{ id: "1", subject: "Build", status: "pending" }]);
    const events = await collect(
        root,
        fakeQuery(
            { type: "system", subtype: "init", session_id: SESSION },
            { type: "stream_event", session_id: SESSION, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Working" } } },
            call("t1", "Read", { file_path: "README.md" }),
            { type: "result", subtype: "success" },
        ),
    );

    expect(todos(events)).toEqual([{ kind: "todos", items: [{ content: "Build", status: "pending" }] }]);
    const index = events.findIndex((event) => event.kind === "todos");
    expect(events[index + 1]).toMatchObject({ kind: "delta", text: "Working" });
});
