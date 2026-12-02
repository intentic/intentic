// What every Claude Code turn's environment pins, whatever the owner's settings say: CLI features the prompt and the
// chat depend on, which the CLI gates off or swaps out by default. Not owner-tunable.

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

export const PINNED_ENV = { ...CHECKLIST_ENV, ...REVIEW_ENV } as const;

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

// What a turn's CLI pins for whether a person reads along: how deep its conversation sits under the spawns above it
// (TurnSpec.spawnDepth), and whether the turn runs unattended (TurnPolicy.unattended).
export const unwatchedEnv = (spawnDepth: number | undefined, unattended: boolean): Readonly<Record<string, string>> =>
    (spawnDepth ?? 0) > 0 || unattended ? UNWATCHED_ENV : {};
