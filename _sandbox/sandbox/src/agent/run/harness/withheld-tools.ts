// The Claude Code built-ins withheld from every turn on that loop, ahead of what the turn's own policy withholds.

// CLI scheduling tools are dead here (the process dies at turn end); automations and the watch tools replace them.
const CLI_SCHEDULER_TOOLS = ["ScheduleWakeup", "CronCreate", "CronDelete", "CronList"];

// Built-ins the sandbox already answers with its own tool, or that cannot work here. Each one's schema rides every
// request, tool search or not, since that defers MCP tools only: these six were ~26k characters (~9k tokens) of every
// prompt, and over 164 sessions in the 21 days to 2026-11-17 not one of them was called.
//   Monitor          run_in_background and mcp__subagents__wait in the turn, mcp__watch__start after it; dies with the CLI
//   Workflow         mcp__subagents__workflow takes the same script, on any provider, with its children on the board
//   ListAgents       the `agents` CLI; SendMessage stays, since resuming an in-process helper goes through it
//   EnterWorktree,   every conversation already works in a worktree of its own, and the sandbox refuses worktree moves
//   ExitWorktree
//   RemoteTrigger    claude.ai routines; automations are this sandbox's
const CLI_SHADOWED_TOOLS = ["Monitor", "Workflow", "ListAgents", "EnterWorktree", "ExitWorktree", "RemoteTrigger"];

// Built-in subagent types that cannot help here, each a line of the Agent tool's listing on every request: the status
// line one configures a terminal UI no turn here draws. A rule naming one type leaves the Agent tool and the rest listed.
const CLI_SHADOWED_AGENTS = ["Agent(statusline-setup)"];

// The CLI's question tool, whose schema (~5.3k characters) rode every request beside the `ui` server's ask (~1.1k) that
// already answered it. The runner mounts `ui` on every turn it offers tools and aliases this name to `mcp__ui__ask`
// (claude-code-runner.ts toolAliases), so a call by the old name, from a skill, the guidance or the CLI's own plan-mode
// reminder (which names it whether listed or not), still reaches the card. The CLI matches a --disallowedTools rule by
// the name alone, expanding aliases only for rules from settings files, so this never refuses `mcp__ui__ask`.
const CARD_SHADOWED_TOOLS = ["AskUserQuestion"];

// The review card's tool, kept only for a turn that runs a review (review-findings.ts reviewTurn).
const REVIEW_TOOLS = ["ReportFindings"];

// CLI skills with no daemon equivalent, off for the model and the slash menu alike (settings skillOverrides): loop and
// schedule need a live process, keybindings-help and update-config target the CLI's own UI, plugin-authoring writes mods
// whose panes and status lines nothing draws under the Agent SDK, fewer-permission-prompts tunes prompts a
// bypassPermissions turn never shows, and init writes a CLAUDE.md where the daemon composes AGENTS.md. Each one listed
// rides every request's skills list (2026-11-30: those last two were 260 characters of it).
export const HIDDEN_SKILLS: Readonly<Record<string, "off">> = Object.fromEntries(
    ["loop", "schedule", "keybindings-help", "update-config", "plugin-authoring", "fewer-permission-prompts", "init"].map((name) => [name, "off"]),
);

// Plan tools and the question card stay, on an unattended turn too: their cards wait for the owner like every other.
export const withheldTools = (policyDisallowed: readonly string[] = [], review = false): string[] => [
    ...new Set([
        ...CLI_SCHEDULER_TOOLS,
        ...CLI_SHADOWED_TOOLS,
        ...CLI_SHADOWED_AGENTS,
        ...CARD_SHADOWED_TOOLS,
        ...(review ? [] : REVIEW_TOOLS),
        ...policyDisallowed,
    ]),
];
