import { currentSubagentsTool, FANOUT_TOOL_ALIASES } from "../fanout-tool-names.js";

// The fan-out tools were `workflow`, `workflow_status` and `workflow_stop` until 2026-12-19: a call by those names, from a
// session resumed from before or a runner not yet updated, still reaches them.

test("an old fan-out name reads as the new one, and every other tool as itself", () => {
    expect(["workflow", "workflow_status", "workflow_stop", "spawn", "fanout"].map(currentSubagentsTool)).toEqual([
        "fanout",
        "fanout_status",
        "fanout_stop",
        "spawn",
        "fanout",
    ]);
});

test("the Claude Code loop's aliases name the full tools", () => {
    expect(FANOUT_TOOL_ALIASES).toEqual({
        mcp__subagents__workflow: "mcp__subagents__fanout",
        mcp__subagents__workflow_status: "mcp__subagents__fanout_status",
        mcp__subagents__workflow_stop: "mcp__subagents__fanout_stop",
    });
});
