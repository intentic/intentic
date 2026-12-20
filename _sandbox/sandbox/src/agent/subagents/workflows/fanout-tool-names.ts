// The fan-out tools' names on the `subagents` server (script-run-tools.ts), and the names they
// had until 2026-12-19, when `workflow`, `workflow_status` and `workflow_stop` said "workflow" of two things: the
// agent's own script and a designed chain of steps (workflows/, the Workflows extension). A call by an old name still
// reaches the new one: the Claude Code loop aliases it (claude-code-runner.ts toolAliases), and the door a runner
// forwards these calls through reads it (runners/fleet/runner-subagents.routes.ts), so a turn resumed from before or a
// runner not yet updated keeps working. A file of its own, importing nothing, so the Claude Code loop can name them
// without loading the code that runs them.
const FANOUT_RENAMED = { workflow: "fanout", workflow_status: "fanout_status", workflow_stop: "fanout_stop" } as const;

const renamed: ReadonlyMap<string, string> = new Map(Object.entries(FANOUT_RENAMED));

/** A `subagents` tool's name as it is now, for a call that may still say the name it had before. */
export const currentSubagentsTool = (name: string): string => renamed.get(name) ?? name;

/** The old full tool names, each mapped to its new one, as the Claude Code loop's `toolAliases` takes them. */
export const FANOUT_TOOL_ALIASES: Readonly<Record<string, string>> = Object.fromEntries(
    Object.entries(FANOUT_RENAMED).map(([old, now]) => [`mcp__subagents__${old}`, `mcp__subagents__${now}`]),
);
