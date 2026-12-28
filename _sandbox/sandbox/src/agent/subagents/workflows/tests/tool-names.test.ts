import { moveAsked } from "../../waiting/move-names.js";
import { SUBAGENT_TOOL_ALIASES } from "../tool-names.js";

// The `subagents` tools by the names they had: from a session resumed from before, and between a runner and a parent
// updated apart, whose own names for the moves never change (waiting/move-names.ts).

test("a tool's older name reaches the one it became, and `settle` none, since a merge would write", () => {
    expect(SUBAGENT_TOOL_ALIASES).toEqual({
        mcp__subagents__workflow: "mcp__subagents__fanout",
        mcp__subagents__workflow_status: "mcp__subagents__wait",
        mcp__subagents__workflow_stop: "mcp__subagents__stop",
        mcp__subagents__fanout_status: "mcp__subagents__wait",
        mcp__subagents__fanout_stop: "mcp__subagents__stop",
        mcp__subagents__cancel: "mcp__subagents__stop",
        mcp__subagents__delegate: "mcp__subagents__spawn",
    });
});

test("a runner's older fan-out names read as the moves they are, and every other move as itself", () => {
    expect(["workflow", "workflow_status", "workflow_stop", "spawn", "fanout"].map((name) => moveAsked(name, {}).name)).toEqual([
        "fanout",
        "fanout_status",
        "fanout_stop",
        "spawn",
        "fanout",
    ]);
});

test("a wait or a cancel on a fan-out's run is that run's own move, its wait held to the wait's ceiling", () => {
    expect(moveAsked("wait", { target: "wfr-1" })).toEqual({ name: "fanout_status", args: { run: "wfr-1", waitSeconds: 600 } });
    expect(moveAsked("wait", { targets: ["wfr-1"], timeoutSeconds: 9_999 })).toEqual({ name: "fanout_status", args: { run: "wfr-1", waitSeconds: 1_800 } });
    expect(moveAsked("wait", { target: "wfr-1", timeoutSeconds: 0 })).toEqual({ name: "fanout_status", args: { run: "wfr-1", waitSeconds: 0 } });
    expect(moveAsked("cancel", { child: "wfr-1" })).toEqual({ name: "fanout_stop", args: { run: "wfr-1" } });
    expect(moveAsked("wait", { target: "sub-1" })).toEqual({ name: "wait", args: { target: "sub-1" } });
});
