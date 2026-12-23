import { WORKSPACE_ROOT } from "@intentic/constants";
import type { InteractionUpdate } from "@cursor/sdk";
import { createCursorEventMapper } from "./cursor-events.js";

const CWD = WORKSPACE_ROOT;

// Type-only guard: zod is overridden to 4 elsewhere but @cursor/sdk needs zod ^3, so pnpm-workspace.yaml exempts it; if
// that exemption breaks, this assignment fails to compile instead of every SDK type silently becoming unknown.
const textDelta: Extract<InteractionUpdate, { type: "text-delta" }> = { type: "text-delta", text: "hello" };

// Casts at the edge: spelling every field of this 16-shape union would test the fixture, not the mapper.
const update = (value: unknown): InteractionUpdate => value as InteractionUpdate;

test("assistant prose streams as deltas, and a plan phase captures it instead", () => {
    expect(createCursorEventMapper(CWD).map(textDelta)).toEqual([{ kind: "delta", text: "hello" }]);

    const planning = createCursorEventMapper(CWD, true);
    expect(planning.map(textDelta)).toEqual([]);
    expect(planning.map(update({ type: "text-delta", text: " world" }))).toEqual([]);
    expect(planning.capture().planText).toBe("hello world");
});

// The next model call may answer a message said meanwhile with more prose and nothing between the two.
test("a model call's prose ends with it, once, and a plan phase's or a silent call's says nothing", () => {
    const over = update({ type: "step-completed", stepId: 1, stepDurationMs: 5 });
    const mapper = createCursorEventMapper(CWD);
    expect([textDelta, textDelta, over, over, textDelta, over].flatMap((each) => mapper.map(each)).map((frame) => frame.kind)).toEqual([
        "delta",
        "delta",
        "text_end",
        "delta",
        "text_end",
    ]);
    expect([textDelta, over].flatMap((each) => createCursorEventMapper(CWD, true).map(each))).toEqual([]);
});

test("a shell call opens a Bash card, not a card headed `shell`", () => {
    const mapper = createCursorEventMapper(CWD);
    const frames = mapper.map(
        update({
            type: "tool-call-started",
            callId: "c1",
            modelCallId: "m1",
            toolCall: { type: "shell", args: { command: "pnpm test" } },
        }),
    );
    expect(frames).toEqual([{ kind: "tool_call", id: "c1", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" }]);
});

test("a write's whole new file is drawn as a diff at CALL time, before any result exists", () => {
    const [frame] = createCursorEventMapper(CWD).map(
        update({
            type: "tool-call-started",
            callId: "c2",
            modelCallId: "m2",
            toolCall: { type: "write", args: { path: "/work/src/a.ts", fileText: "export const a = 1;\n" } },
        }),
    );
    expect(frame).toMatchObject({
        kind: "tool_call",
        name: "Write",
        category: "edit",
        target: "src/a.ts",
        content: [{ type: "diff", path: "src/a.ts", newText: "export const a = 1;\n" }],
    });
});

test("an edit's result carries the vendor's own diff, as text", () => {
    const mapper = createCursorEventMapper(CWD);
    mapper.map(update({ type: "tool-call-started", callId: "c3", modelCallId: "m3", toolCall: { type: "edit", args: { path: "/work/a.ts" } } }));
    expect(
        mapper.map(
            update({
                type: "tool-call-completed",
                callId: "c3",
                modelCallId: "m3",
                toolCall: { type: "edit", args: { path: "/work/a.ts" }, result: { status: "success", value: { diffString: "@@ -1 +1 @@\n-a\n+b\n" } } },
            }),
        ),
    ).toEqual([{ kind: "tool_call_update", id: "c3", status: "completed", content: [{ type: "text", text: "@@ -1 +1 @@\n-a\n+b\n" }] }]);
});

test("a failed call reports the vendor's own sentence, not a generic one", () => {
    const frames = createCursorEventMapper(CWD).map(
        update({
            type: "tool-call-completed",
            callId: "c4",
            modelCallId: "m4",
            toolCall: { type: "read", args: { path: "/work/gone.ts" }, result: { status: "error", error: { message: "no such file" } } },
        }),
    );
    // Heard of first by its completion: drawn once, already finished.
    expect(frames).toEqual([
        { kind: "tool_call", id: "c4", name: "Read", category: "read", status: "in_progress", target: "gone.ts", locations: [{ path: "gone.ts" }] },
        { kind: "tool_call_update", id: "c4", status: "failed", content: [{ type: "text", text: "no such file" }] },
    ]);
});

// The SDK's results are `{ status: "success", value }` (its tool-call-types); reading them flat kept every successful
// call's output out of the record.
test("a successful call keeps what it returned, and a command its exit code", () => {
    const mapper = createCursorEventMapper(CWD);
    const finished = (callId: string, toolCall: unknown) => {
        mapper.map(update({ type: "tool-call-started", callId, modelCallId: callId, toolCall }));
        return mapper.map(update({ type: "tool-call-completed", callId, modelCallId: callId, toolCall }));
    };
    expect(finished("s1", { type: "shell", args: { command: "false" }, result: { status: "success", value: { exitCode: 1, signal: "", stdout: "out", stderr: "err", executionTime: 3 } } })).toEqual([
        { kind: "tool_call_update", id: "s1", status: "completed", content: [{ type: "text", text: "out\nerr" }], exitCode: 1 },
    ]);
    expect(finished("r1", { type: "read", args: { path: "/work/a.ts" }, result: { status: "success", value: { content: "const a = 1;", totalLines: 1, fileSize: 12 } } })).toEqual([
        { kind: "tool_call_update", id: "r1", status: "completed", content: [{ type: "text", text: "const a = 1;" }] },
    ]);
    const grep = {
        type: "grep",
        args: { pattern: "users" },
        result: {
            status: "success",
            value: {
                workspaceResults: {
                    [CWD]: { type: "content", output: { matches: [{ file: "api/a.ts", lineNumber: 3, line: "from(users)" }], totalMatches: 1 } },
                    "/work/b": { type: "files", output: { files: ["b.ts"], count: 1 } },
                },
            },
        },
    };
    expect(finished("g1", grep)).toEqual([{ kind: "tool_call_update", id: "g1", status: "completed", content: [{ type: "text", text: "api/a.ts:3:from(users)\nb.ts" }] }]);
    const glob = { type: "glob", args: { globPattern: "*.ts" }, result: { status: "success", value: { files: ["a.ts", "b.ts"], totalFiles: 2, clientTruncated: false, ripgrepTruncated: false } } };
    expect(finished("f1", glob)).toEqual([{ kind: "tool_call_update", id: "f1", status: "completed", content: [{ type: "text", text: "a.ts\nb.ts" }] }]);
    const ls = {
        type: "ls",
        args: { path: "/work/src" },
        result: { status: "success", value: { directoryTreeRoot: { absPath: `${CWD}/src`, childrenFiles: [{ name: "a.ts" }], childrenDirs: [{ absPath: `${CWD}/src/lib`, childrenFiles: [], childrenDirs: [] }] } } },
    };
    expect(finished("l1", ls)).toEqual([{ kind: "tool_call_update", id: "l1", status: "completed", content: [{ type: "text", text: "/work/src/\n/work/src/a.ts\n/work/src/lib/" }] }]);
});

// An MCP call's own arguments sit under `args`, beside the server and tool names; with no one-line target among them,
// the card keeps them as its input, and the call's reply as its output.
test("an MCP call keeps its arguments as input and its reply as output", () => {
    const mapper = createCursorEventMapper(CWD);
    const call = { type: "mcp", args: { providerIdentifier: "diagnostics", toolName: "errors", args: { sinceMinutes: 30 } } };
    expect(mapper.map(update({ type: "tool-call-started", callId: "m1", modelCallId: "m1", toolCall: call }))).toEqual([
        { kind: "tool_call", id: "m1", name: "mcp__diagnostics__errors", server: "diagnostics", category: "other", status: "in_progress", input: '{"sinceMinutes":30}' },
    ]);
    expect(
        mapper.map(update({ type: "tool-call-completed", callId: "m1", modelCallId: "m1", toolCall: { ...call, result: { status: "success", value: { content: [{ text: { text: "No lines." } }] } } } })),
    ).toEqual([{ kind: "tool_call_update", id: "m1", status: "completed", content: [{ type: "text", text: "No lines." }] }]);
});

// Cursor files the daemon's own tools under one server of its making; the transcript names them as every runtime's does.
test("one of the daemon's own tools is shown under its own server's name", () => {
    const call = { type: "mcp", args: { providerIdentifier: "custom-user-tools", toolName: "mcp__subagents__spawn", args: { prompt: "port it" } } };
    expect(createCursorEventMapper(CWD).map(update({ type: "tool-call-started", callId: "m2", modelCallId: "m2", toolCall: call }))).toEqual([
        expect.objectContaining({ kind: "tool_call", name: "mcp__subagents__spawn", server: "subagents" }),
    ]);
});

test("a start arriving after its own completion is not drawn a second time, nor reopened", () => {
    const mapper = createCursorEventMapper(CWD);
    const call = { type: "glob", args: { globPattern: "*.md" }, result: { status: "success", value: { files: [], totalFiles: 0, clientTruncated: false, ripgrepTruncated: false } } };
    expect(mapper.map(update({ type: "tool-call-completed", callId: "x1", modelCallId: "x1", toolCall: call })).map((frame) => frame.kind)).toEqual(["tool_call", "tool_call_update"]);
    expect(mapper.map(update({ type: "tool-call-started", callId: "x1", modelCallId: "x1", toolCall: call }))).toEqual([]);
});

// Each frame carries all of the output so far, so one per delta sent a long log whole for every piece of it.
test("live shell output accumulates, because content REPLACES rather than appends, at most a few times a second", () => {
    const mapper = createCursorEventMapper(CWD);
    const call = { type: "shell", args: { command: "ls" } };
    mapper.map(update({ type: "tool-call-started", callId: "c5", modelCallId: "m5", toolCall: call }));
    expect(mapper.map(update({ type: "shell-output-delta", event: { output: "one\n" } }))).toEqual([
        { kind: "tool_call_update", id: "c5", content: [{ type: "text", text: "one\n" }] },
    ]);
    expect(mapper.map(update({ type: "shell-output-delta", event: { output: "two\n" } }))).toEqual([]);
    // A result with no output of its own leaves the card with what the command printed, the held back piece included.
    expect(mapper.map(update({ type: "tool-call-completed", callId: "c5", modelCallId: "m5", toolCall: call }))).toEqual([
        { kind: "tool_call_update", id: "c5", status: "completed", content: [{ type: "text", text: "one\ntwo\n" }] },
    ]);
});

// Shell-output payloads are an untyped SDK passthrough; an unrecognised shape is dropped, not thrown, since the card
// catches up when the call completes.
test("an unrecognised shell-output shape is dropped, not thrown on", () => {
    const mapper = createCursorEventMapper(CWD);
    mapper.map(update({ type: "tool-call-started", callId: "c6", modelCallId: "m6", toolCall: { type: "shell", args: { command: "ls" } } }));
    expect(mapper.map(update({ type: "shell-output-delta", event: { somethingElse: 3 } }))).toEqual([]);
});

test("output with no shell call in flight belongs to nothing and is dropped", () => {
    expect(createCursorEventMapper(CWD).map(update({ type: "shell-output-delta", event: { output: "orphan" } }))).toEqual([]);
});

// cancelled maps to completed: the alternative leaves a checklist that can never finish.
test("todos become a todos frame, and Cursor's fourth state is mapped rather than dropped", () => {
    expect(
        createCursorEventMapper(CWD).map(
            update({
                type: "tool-call-started",
                callId: "c7",
                modelCallId: "m7",
                toolCall: {
                    type: "updateTodos",
                    args: {
                        todos: [
                            { content: "one", status: "inProgress" },
                            { content: "two", status: "cancelled" },
                            { content: "three", status: "pending" },
                        ],
                    },
                },
            }),
        ),
    ).toEqual([
        {
            kind: "todos",
            items: [
                { content: "one", status: "in_progress" },
                { content: "two", status: "completed" },
                { content: "three", status: "pending" },
            ],
        },
    ]);
});

test("usage is summed across a turn's phases and reported once", () => {
    const mapper = createCursorEventMapper(CWD);
    expect(mapper.usage()).toBeUndefined();
    const usage = { inputTokens: 10, outputTokens: 4, cacheReadTokens: 2, cacheWriteTokens: 1, reasoningTokens: 3 };
    mapper.map(update({ type: "turn-ended", usage }));
    mapper.map(update({ type: "turn-ended", usage }));
    expect(mapper.usage()).toEqual({ kind: "usage", inputTokens: 20, outputTokens: 8, cacheReadTokens: 4, cacheCreationTokens: 2 });
});

test("a turn that ended without reporting usage sends no usage frame", () => {
    const mapper = createCursorEventMapper(CWD);
    mapper.map(update({ type: "turn-ended" }));
    expect(mapper.usage()).toBeUndefined();
});

// Cursor's task tool runs a subagent and streams its steps nested on the task call; drawn as the Claude loop's are.
test("a task's subagent sits on its card, its nested steps under it, its last words its report", () => {
    const mapper = createCursorEventMapper(CWD);
    const task = { type: "task", args: { description: "Map the reads", prompt: "Find every read of users.", subagentType: { kind: "explore" }, model: "composer-2.5" } };
    const nested = (taskUpdate: unknown): InteractionUpdate => update({ type: "tool-call-delta", callId: "t1", modelCallId: "m1", taskUpdate });
    const frames = [
        ...mapper.map(update({ type: "tool-call-started", callId: "t1", modelCallId: "m1", toolCall: task })),
        ...mapper.map(nested({ type: "thinking-delta", text: "where are the reads" })),
        ...mapper.map(nested({ type: "tool-call-started", callId: "g1", toolCall: { type: "grep", args: { pattern: "from(users)" } } })),
        ...mapper.map(
            nested({
                type: "tool-call-completed",
                callId: "g1",
                toolCall: {
                    type: "grep",
                    args: { pattern: "from(users)" },
                    result: { status: "success", value: { workspaceResults: { [CWD]: { type: "files", output: { files: ["api/a.ts"], count: 1 } } } } },
                },
            }),
        ),
        ...mapper.map(nested({ type: "tool-call-started", callId: "u1", toolCall: { type: "updateTodos", args: { todos: [] } } })),
        ...mapper.map(nested({ type: "text-delta", text: "Found 7 reads." })),
        ...mapper.map(
            update({
                type: "tool-call-completed",
                callId: "t1",
                modelCallId: "m1",
                toolCall: { ...task, result: { status: "success", value: { isBackground: false, conversationSteps: [{ assistantMessage: { text: "Found 7 reads." } }] } } },
            }),
        ),
    ];
    expect(frames).toEqual([
        { kind: "tool_call", id: "t1", name: "Task", category: "other", status: "in_progress", input: JSON.stringify(task.args) },
        { kind: "subagent", id: "t1", subagentKind: "subagent", agentType: "explore", description: "Map the reads", model: "composer-2.5" },
        { kind: "thinking", text: "where are the reads", parentToolUseId: "t1" },
        { kind: "tool_call", id: "g1", name: "Grep", category: "search", status: "in_progress", target: "from(users)", parentToolUseId: "t1" },
        { kind: "subagent_update", id: "t1", toolUses: 1, lastTool: "Grep" },
        { kind: "tool_call_update", id: "g1", status: "completed", content: [{ type: "text", text: "api/a.ts" }] },
        { kind: "delta", text: "Found 7 reads.", parentToolUseId: "t1" },
        { kind: "tool_call_update", id: "t1", status: "completed" },
        { kind: "subagent_update", id: "t1", status: "completed", summary: "Found 7 reads." },
    ]);
});

// A background subagent's end reaches only its parent's model; the run holds until it ends, so a run that ran through
// saw it end, and one cut short leaves it to the turn to close.
test("a subagent sent into the background ends with the run that waited for it, and fails in the vendor's own words", () => {
    const mapper = createCursorEventMapper(CWD);
    const task = (callId: string) => ({ type: "task", args: { description: `task ${callId}`, prompt: "…" } });
    mapper.map(update({ type: "tool-call-started", callId: "bg", modelCallId: "m1", toolCall: task("bg") }));
    mapper.map(update({ type: "tool-call-started", callId: "bad", modelCallId: "m2", toolCall: task("bad") }));
    const backgrounded = mapper.map(
        update({ type: "tool-call-completed", callId: "bg", modelCallId: "m1", toolCall: { ...task("bg"), result: { status: "success", value: { isBackground: true, backgroundReason: "agentRequest" } } } }),
    );
    const failed = mapper.map(update({ type: "tool-call-completed", callId: "bad", modelCallId: "m2", toolCall: { ...task("bad"), result: { status: "error", error: { message: "Task failed" } } } }));
    expect(backgrounded.filter((frame) => frame.kind === "subagent_update")).toEqual([]);
    expect(failed.filter((frame) => frame.kind === "subagent_update")).toEqual([{ kind: "subagent_update", id: "bad", status: "failed", error: "Task failed" }]);
    expect(mapper.ending(true)).toEqual([{ kind: "subagent_update", id: "bg", status: "completed" }]);
    expect(createCursorEventMapper(CWD).ending(false)).toEqual([]);
});

test("updates with no UI meaning are dropped", () => {
    const mapper = createCursorEventMapper(CWD);
    for (const type of ["partial-tool-call", "tool-call-delta", "token-delta", "step-started", "step-completed", "summary", "thinking-completed"]) {
        expect(mapper.map(update({ type, callId: "x", tokens: 1 }))).toEqual([]);
    }
});
