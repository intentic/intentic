// What every Claude Code turn's environment pins, whatever the owner's settings say: CLI features the prompt and the
// chat depend on, which the CLI gates off or swaps out by default. Not owner-tunable.

import { BASH_MAX_TIMEOUT_MS } from "../../tools/agent-terminals.js";

// The checklist tools: newer models gate Task*/TodoWrite off by default, but the prompt and the reducer both depend on
// them.
const CHECKLIST_ENV = { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1", CLAUDE_CODE_ENABLE_TASKS: "1" } as const;

// Turns off the CLI's own switch to another model when the provider's safety classifier stops a response, so a flagged
// turn ends for the person to choose (2026-09-30: asked every time, the owner's call over switching automatically).
const REFUSAL_ENV = { CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1" } as const;

// A turn that asked for a fallback (TurnPolicy.safeguardFallback, 2026-12-01: for runs nobody can answer, a benchmark or
// an automation set so) keeps the CLI's switch: the model the CLI's own cascade names goes on in the same turn (Opus 5.5
// onto Opus 4.8 for a cyber flag), as a bare Claude Code does, and the stream says so (claude-code-stream.ts). A flag on
// that model too ends the turn held, as every other does.
export const refusalEnv = (safeguardFallback: boolean): Readonly<Record<string, string>> => (safeguardFallback ? {} : REFUSAL_ENV);

// `/code-review` reports its findings through the ReportFindings tool, which the chat draws as one card
// (review-findings.ts). Without the flag the review runs in a forked agent and its findings come back as prose. The flag
// only picks that mode where the tool is listed; it does not list the tool, which only a review turn keeps
// (withheld-tools.ts), so it costs the other turns nothing.
const REVIEW_ENV = { CLAUDE_CODE_REPORT_FINDINGS: "1" } as const;

// How long a turn's first request waits for its MCP servers. Left alone, the CLI waits for every one until it connects or
// fails, so one connected server that never answered held each turn of every conversation for its 30 s connect timeout
// (2026-12-28, CLI 0.3.358). Three seconds is past what a healthy server takes, the daemon's own on loopback included: at a
// load average of 70, twelve of those were in under a one-second wait. One that takes longer is not lost: the CLI goes on
// connecting it, and names its tools to the model on the first request after (measured with one that took 8 s). The
// in-process servers (`ui`, `subagents`…) keep a wait of their own whatever this says.
const MCP_START_ENV = { CLAUDE_CODE_MCP_STARTUP_WAIT_MS: "3000" } as const;

export const PINNED_ENV = { ...CHECKLIST_ENV, ...REVIEW_ENV, ...MCP_START_ENV } as const;

// The CLI's nudges to a person-facing session, off where no person reads along: a spawned child (TurnSpec.spawnDepth above
// 0), whose parent reads only its final report, and an unattended turn (TurnPolicy.unattended: an automation, a loop, a
// scheduled run, a benchmark), whose prompt says nobody is watching. Both were found on children's requests (2026-12-01),
// named in the bundled CLI 2.1.332: "The user hasn't heard from you in a while…" is the `silent_turn_reminder`
// attachment, whose model gate the tri-state CLAUDE_CODE_SILENT_TURN_REMINDER overrides ("0" is off); "The task tools
// haven't been used recently…" is the `task_reminder` attachment (and `todo_reminder` beside it), skipped while
// CLAUDE_CODE_TODO_REMINDER_MODE is "off" (it takes "baseline" or "off"). An unattended 90-minute benchmark turn got 50 of
// the first and 55 of the second (2026-12-02, LHTB chess-mate) under a prompt saying nobody was watching. The Task tools
// themselves stay on (CHECKLIST_ENV): a child's checklist is still read off its card on the board. A top-level turn a
// person can watch keeps both.
const UNWATCHED_ENV = { CLAUDE_CODE_SILENT_TURN_REMINDER: "0", CLAUDE_CODE_TODO_REMINDER_MODE: "off" } as const;

// The longest a foreground Bash call may run, by the same split. A fixed cutoff forces polling (FreeHand, arXiv
// 2612.02442: Claude Code's two-minute default and its reminders cost 298 turns on one task, where one call that waited 24
// minutes did it), so where nobody reads along the model may name up to an hour, the Harbor bridge's own maximum. A
// person-facing turn keeps the CLI's ten minutes: a long foreground call holds back a message the person sends mid-turn.
// The bundled CLI (2.1.337) reads BASH_MAX_TIMEOUT_MS for the ceiling it enforces and for the figure its Bash tool's
// description names ("up to …ms / … minutes"); the turn's tmux-run wall is set below the same figure (agent-terminals.ts).
const UNWATCHED_BASH_MAX_TIMEOUT_MS = 3_600_000;
export const bashMaxTimeoutMs = (spawnDepth: number | undefined, unattended: boolean): number =>
    (spawnDepth ?? 0) > 0 || unattended ? UNWATCHED_BASH_MAX_TIMEOUT_MS : BASH_MAX_TIMEOUT_MS;

// The keys of a turn's env its flag layer pins over every settings file beside the routing keys (pinnedRouting): a
// settings file's `env` outranks the process env, and a Bash ceiling there the tmux-run wall did not follow would kill a
// queued call before tmux-run hands it back.
const FLAG_PINNED_ENV = ["BASH_MAX_TIMEOUT_MS"] as const;

// What a turn's CLI pins for whether a person reads along: how deep its conversation sits under the spawns above it
// (TurnSpec.spawnDepth), and whether the turn runs unattended (TurnPolicy.unattended). The Bash ceiling is pinned either
// way, so the one the CLI enforces is always the one the wall was computed from.
export const unwatchedEnv = (spawnDepth: number | undefined, unattended: boolean) => {
    const ceiling = { BASH_MAX_TIMEOUT_MS: String(bashMaxTimeoutMs(spawnDepth, unattended)) };
    return (spawnDepth ?? 0) > 0 || unattended ? { ...UNWATCHED_ENV, ...ceiling } : ceiling;
};

// The env keys that decide where the CLI sends a model request: its base URLs, the cloud-provider switches that send
// it to Bedrock, Vertex or Foundry instead, the unix socket it may dial, and the proxies that see every byte of it.
// A settings file's `env` overrides the process env the daemon hands the CLI, and the user's and the project's
// settings files are both writable from a turn, so one line there would send the next turn around the privacy
// shield's gateway, with the turn's credential (2026-10-06, measured on CLI 0.3.289). The flag layer outranks both.
// `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL` goes with the base URL: whether the CLI reads it as Anthropic's own API
// (harness-credentials.ts), set only for the gateway that stands in a stored account's current token.
const ROUTING_ENV = [
    "ANTHROPIC_BASE_URL",
    "_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL",
    "ANTHROPIC_UNIX_SOCKET",
    "CLAUDE_CODE_API_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
    "CLAUDE_CODE_USE_MANTLE",
    "CLAUDE_CODE_USE_GATEWAY",
    "ANTHROPIC_BEDROCK_BASE_URL",
    "ANTHROPIC_VERTEX_BASE_URL",
    "ANTHROPIC_FOUNDRY_BASE_URL",
    "ANTHROPIC_AWS_BASE_URL",
    "ANTHROPIC_GOOGLE_CLOUD_BASE_URL",
    "ANTHROPIC_BEDROCK_MANTLE_BASE_URL",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
] as const;

// The settings keys whose value is a command the CLI runs on its own, outside every hook and gate: credential and
// endpoint helpers (apiKeyHelper ran from a project file before any approval) and the launcher prefix. The daemon
// supplies the turn's credential and endpoint itself, so none of them has anything to do in a turn; empty is unset.
const UNSET_COMMANDS = {
    apiKeyHelper: "",
    awsAuthRefresh: "",
    awsCredentialExport: "",
    gcpAuthRefresh: "",
    otelHeadersHelper: "",
    proxyAuthHelper: "",
    processWrapper: "",
};

// What the flag layer pins over every settings file: each routing key and the Bash ceiling (FLAG_PINNED_ENV) as the
// daemon's own env for the turn has it (empty where it has none, which the CLI reads as unset), and every command key
// emptied.
export const pinnedRouting = (env: Readonly<Record<string, string | undefined>>) => ({
    env: Object.fromEntries([...ROUTING_ENV, ...FLAG_PINNED_ENV].map((key) => [key, env[key] ?? ""])),
    ...UNSET_COMMANDS,
});
