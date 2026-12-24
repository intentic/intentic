import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { runAgent } from "./claude-code-runner.js";
import { taskStoreDir } from "../task-store.js";
import { parkedCards } from "../../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";

// Task verbs fold into one live checklist instead of tool cards, and a resumed turn's fold is seeded from the id-keyed
// list the previous turn left on disk (task-store.ts). Integration suite: reads a real store on disk.

const actors = memoryFleet().conversations;
const cards = parkedCards(actors);

// Stands in for the installed CLI's preset, so a turn here never spawns one to read it.
jest.doMock("../../prompt/preset-prompt.js", () => ({
    presetSystemPrompt: async () => ({ text: "For actions that are hard to reverse, confirm first.", version: "2.1.0" }),
}));

const SESSION = "6e296ad0-8660-428e-aa79-b014a3c61004";
const SUCCESS = { type: "result", subtype: "success" };

// A turn resuming SESSION over a store holding `left`, the tasks a previous turn left it, each as [subject, status].
const collect = async (left: readonly (readonly [string, string])[], ...messages: unknown[]): Promise<AgentEvent[]> => {
    const sessionStore = mkdtempSync(join(tmpdir(), "checklist-"));
    const dir = taskStoreDir(sessionStore, SESSION);
    mkdirSync(dir, { recursive: true });
    for (const [at, [subject, status]] of left.entries()) {
        const id = String(at + 1);
        writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, subject, status, description: subject, blocks: [], blockedBy: [] }));
    }
    return Array.fromAsync(
        runAgent(
            actors,
            {
                execution: unstubbed("execution", {}),
                spec: { prompt: "carry on", cwd: WORKSPACE_ROOT, sessionStore, sessionId: SESSION },
                policy: {},
                tools: {},
                credential: { kind: "container" },
                hooks: { cards },
                signal: new AbortController().signal,
            },
            async function* () {
                // SAFETY: canned frames carry only the fields runAgent reads.
                yield* messages as SDKMessage[];
            },
        ),
    );
};

// An assistant frame tagged with the running session id, which is what the fold keys off; a subagent's names its parent.
const call = (id: string, name: string, input: unknown, { session = SESSION, parent }: { session?: string; parent?: string } = {}) => ({
    type: "assistant",
    session_id: session,
    ...(parent === undefined ? {} : { parent_tool_use_id: parent }),
    message: { content: [{ type: "tool_use", id, name, input }] },
});
const result = (id: string, text: string, output?: object) => ({
    type: "user",
    ...(output === undefined ? {} : { tool_use_result: output }),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
});

// Every list the turn showed, each as [subject, status] rows.
const lists = (events: readonly AgentEvent[]) => events.flatMap((event) => (event.kind === "todos" ? [event.items.map(({ content, status }) => [content, status])] : []));
const toolCards = (events: readonly AgentEvent[]) => events.flatMap((event) => (event.kind === "tool_call" ? [event.name] : []));

const CREATED = [call("t1", "TaskCreate", { subject: "Draw the mark" }), result("t1", "Task #1 created successfully: Draw the mark")];

test("the conversation's own Task verbs become the checklist, a subagent's leave it alone, and none of them is a tool card", async () => {
    const events = await collect(
        [],
        ...CREATED,
        call("t2", "TaskUpdate", { taskId: "1", status: "in_progress" }),
        // The child's TaskCreate and its TaskList, which would otherwise replace the parent's list wholesale.
        call("d1", "Agent", { prompt: "review the diff" }),
        call("c1", "TaskCreate", { subject: "Read the diff" }, { parent: "d1" }),
        result("c1", "Task #1 created successfully: Read the diff"),
        call("c2", "TaskList", {}, { parent: "d1" }),
        result("c2", "#1 [completed] Read the diff"),
        SUCCESS,
    );
    expect(lists(events)).toEqual([[["Draw the mark", "pending"]], [["Draw the mark", "in_progress"]]]);
    expect(toolCards(events)).toEqual(["Agent"]);
});

// The CLI's structured output (`tool_use_result`, sdk-tools.d.ts TaskCreateOutput/TaskListOutput) is read before the text
// the model sees, so a CLI that rewords that text still keeps the checklist live.
test("a Task verb's structured output keeps the checklist, whatever its text says", async () => {
    const events = await collect(
        [],
        call("t1", "TaskCreate", { subject: "Draw the mark" }),
        result("t1", "Created a task: Draw the mark", { task: { id: "1", subject: "Draw the mark" } }),
        call("t2", "TaskList", {}),
        result("t2", "Your tasks:\n- Draw the mark (done)", { tasks: [{ id: "1", subject: "Draw the mark", status: "completed", blockedBy: [] }] }),
        SUCCESS,
    );
    expect(lists(events)).toEqual([[["Draw the mark", "pending"]], [["Draw the mark", "completed"]]]);
});

test("a resumed turn shows the session's list from its first frame, and its updates to last turn's tasks apply", async () => {
    const events = await collect(
        [
            ["Plan", "completed"],
            ["Build", "in_progress"],
        ],
        call("t1", "TaskUpdate", { taskId: "2", status: "completed" }),
        SUCCESS,
    );
    expect(events.slice(0, 2).map((event) => event.kind)).toEqual(["session", "todos"]);
    expect(lists(events)).toEqual([
        [
            ["Plan", "completed"],
            ["Build", "in_progress"],
        ],
        [
            ["Plan", "completed"],
            ["Build", "completed"],
        ],
    ]);
});

test("a resumed turn that never updates a task inherits its checklist once prose starts", async () => {
    const words = { type: "stream_event", session_id: SESSION, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Working" } } };
    const events = await collect([["Build", "pending"]], { type: "system", subtype: "init", session_id: SESSION }, words, SUCCESS);
    expect(events.map((event) => event.kind).filter((kind) => kind === "todos" || kind === "delta")).toEqual(["todos", "delta"]);
});

test("restoring a session that is immediately refused does not repeat its checklist", async () => {
    const events = await collect(
        [["Build", "pending"]],
        { type: "system", subtype: "init", session_id: SESSION },
        { type: "assistant", session_id: SESSION, error: "rate_limit", message: { content: [] } },
    );
    expect(events).toContainEqual(expect.objectContaining({ kind: "error", code: "provider-outage" }));
    expect(lists(events)).toEqual([]);
});

// The same task id in another session is another task.
test("a seed for a session the CLI did not resume is dropped, and the fold starts as empty as a first turn's", async () => {
    const events = await collect([["Plan", "pending"]], call("t1", "TaskUpdate", { taskId: "1", status: "completed" }, { session: "0f0f0f0f-fresh-session" }), SUCCESS);
    expect(lists(events)).toEqual([]);
});
