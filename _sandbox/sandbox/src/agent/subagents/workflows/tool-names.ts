// The `subagents` server's tool names from before, and the tool each is now, as the Claude Code loop's `toolAliases`
// takes them, for a session resumed from then:
// - until 2026-12-19 the fan-out tools were `workflow`, `workflow_status` and `workflow_stop`, which said "workflow" of
//   two things: the agent's own script and a designed chain of steps (workflows/, the Workflows extension);
// - until 2026-12-28 a fan-out was read and stopped by tools of its own, a subagent cancelled by `cancel`, and a task
//   handed to another sandbox by `delegate` (subagent-wait.ts has what they became).
// The new tool takes other arguments, so such a call is told which, and never acts on a guess; `settle` is `merge` only
// with `alreadyIn`, so it is left out rather than reach a merge. Between a runner and its parent the old names are the
// wire's own and stay (waiting/move-names.ts). A file of its own, importing nothing, so the Claude Code loop can name them
// without loading the code that runs them.
const NOW = {
    workflow: "fanout",
    workflow_status: "wait",
    workflow_stop: "stop",
    fanout_status: "wait",
    fanout_stop: "stop",
    cancel: "stop",
    delegate: "spawn",
} as const;

/** The old full tool names, each mapped to its new one. */
export const SUBAGENT_TOOL_ALIASES: Readonly<Record<string, string>> = Object.fromEntries(
    Object.entries(NOW).map(([old, now]) => [`mcp__subagents__${old}`, `mcp__subagents__${now}`]),
);
