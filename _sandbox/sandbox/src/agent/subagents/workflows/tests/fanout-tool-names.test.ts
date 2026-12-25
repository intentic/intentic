import { currentSubagentsTool } from "../fanout-tool-names.js";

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
