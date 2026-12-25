import { WORKSPACE_ROOT } from "@intentic/constants";
import { sessionUpdateEvent } from "./acp-events.js";

// The reading itself is @intentic/acp-events' own; what the daemon adds is where a path lands and how its terminals exited.

test("the paths an agent names land on the workspace's own routes", () => {
    const path = `${WORKSPACE_ROOT}/src/app.ts`;
    const update = { sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit", kind: "edit", locations: [{ path, line: 3 }], content: [{ type: "diff", path, oldText: "a", newText: "b" }] } as const;
    expect(sessionUpdateEvent({ ...update, locations: [...update.locations], content: [...update.content] }, WORKSPACE_ROOT)).toMatchObject({
        locations: [{ path: "src/app.ts", line: 3 }],
        content: [{ type: "diff", path: "src/app.ts" }],
    });
});

// Without a number, a completed call reads as a pass whatever its command did (agent-verification.ts).
test.each([
    [{ rawOutput: { exitCode: 2, output: "1 failed" } }, 2],
    [{ rawOutput: { exit_code: 0 } }, 0],
    [{ rawOutput: { exitStatus: { exitCode: 1 } } }, 1],
    [{ content: [{ type: "terminal" as const, terminalId: "term-1" }] }, 127],
    [{ rawOutput: "plain text" }, undefined],
    [{ status: "in_progress" as const, rawOutput: { exitCode: 1 } }, undefined],
])("a finished call's exit code is what its output or its embedded terminal reports: %j", (rest, exitCode) => {
    const event = sessionUpdateEvent({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", ...rest }, WORKSPACE_ROOT, (id) => (id === "term-1" ? 127 : undefined));
    expect(event).toMatchObject({ kind: "tool_call_update" });
    expect(event?.kind === "tool_call_update" ? event.exitCode : -1).toBe(exitCode);
});
