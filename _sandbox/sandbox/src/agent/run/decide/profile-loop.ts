import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import type { HarnessCredential, TurnPolicy, TurnSpec } from "../../providers/agent-request.js";
import { QUIET_CLI_ENV } from "../../providers/harness-credentials.js";
import { opt } from "../../../opt.js";
import { resultCharsFor } from "../../../guard/mcp-output.js";
import { CORE_BUILTINS, profileSettings } from "./harness-profile.js";

// What a turn's harness profile (contract models/harness/harness-profile.ts) changes about the Claude Code loop itself, beside
// what planning composed for it: which built-ins the CLI lists, how its skill listing is cut, when it compacts, how
// much one tool result may take, and which requests it makes that the turn did not ask for. Every name below was read
// out of the bundled CLI (Claude Code 2.1.337); the full profile changes none of them, so a first-party turn's CLI
// starts exactly as it did.

// What rides beside them, each for a reason of its own. `Skill` is how the CLI loads a skill its index names, and the
// index is listed only while the tool is: without it the names would point nowhere. `ExitPlanMode` only on a turn the
// person put in plan mode, which has no other way to hand its plan over; a core-tools turn cannot enter the mode itself.
const SKILL_TOOL = "Skill";
const PLAN_EXIT_TOOL = "ExitPlanMode";

/**
 * The CLI's built-in tools for the turn (the SDK's `tools`), or undefined to leave its whole preset. A list rather than
 * a longer deny list, so a built-in a later CLI adds is not offered to a model that was never told of it: no Agent or
 * Task, no checklist, no web tools, no notebook editor, no plan mode, no tool search. What the policy denies still
 * applies on top (a read-only role's Edit and Write).
 */
export const profileBuiltins = (profile: HarnessProfile | undefined, planning: boolean): string[] | undefined =>
    profileSettings(profile).tools === "core" ? [...CORE_BUILTINS, SKILL_TOOL, ...(planning ? [PLAN_EXIT_TOOL] : [])] : undefined;

/**
 * The two tool lists the SDK takes for a turn: the built-ins the CLI lists at all, where the profile narrows them, and
 * the names the turn's policy allows (the Visitor chat allowlist), as it gave them.
 */
export const loopToolLists = (
    request: { readonly spec: Pick<TurnSpec, "harnessProfile">; readonly policy: Pick<TurnPolicy, "allowedTools"> },
    permissionMode: PermissionMode,
) => ({
    ...opt("tools", profileBuiltins(request.spec.harnessProfile, permissionMode === "plan")),
    ...opt("allowedTools", request.policy.allowedTools?.slice()),
});

// The CLI's own caps, above which a scaled one would only restate the default: 25,000 tokens for an MCP tool's result
// and for a file read, 30,000 characters for a command's output.
const MCP_OUTPUT_TOKENS = 25_000;
const FILE_READ_TOKENS = 25_000;
const BASH_OUTPUT_CHARS = 30_000;
const CHARS_PER_TOKEN = 4;

// One tool result's share of a declared window, as the three caps the CLI reads. Said only where it is under the CLI's
// own, so a large window keeps the defaults.
const resultCaps = (window: number, share: number) => {
    const tokens = Math.floor(window * share);
    return {
        ...opt("MAX_MCP_OUTPUT_TOKENS", tokens < MCP_OUTPUT_TOKENS ? String(tokens) : undefined),
        ...opt("CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS", tokens < FILE_READ_TOKENS ? String(tokens) : undefined),
        ...opt("BASH_MAX_OUTPUT_LENGTH", tokens * CHARS_PER_TOKEN < BASH_OUTPUT_CHARS ? String(tokens * CHARS_PER_TOKEN) : undefined),
    };
};

// The three caps a profile scales to a turn's window, where it scales them at all.
const capsOf = (profile: HarnessProfile | undefined, window: number | undefined) => {
    const share = profileSettings(profile).toolResultShare;
    return window === undefined || share === undefined ? undefined : resultCaps(window, share);
};

/**
 * The most characters of one MCP result's text a turn hands over, where its profile lowers the CLI's cap
 * (MAX_MCP_OUTPUT_TOKENS, under the CLI's own 25,000 for a small declared window); undefined for the default. What cuts
 * a result for that turn (the bridge's door, `wait`) cuts to it, or the CLI saves a result its default would have
 * handed over to a file of its own.
 */
export const turnResultCharsOf = (spec: Pick<TurnSpec, "harnessProfile" | "declaredWindow">): number | undefined => {
    const tokens = capsOf(spec.harnessProfile, spec.declaredWindow)?.MAX_MCP_OUTPUT_TOKENS;
    return tokens === undefined ? undefined : resultCharsFor(Number(tokens));
};

// The requests the CLI makes beside the turn's own: a suggested next prompt, a summary for a person who stepped away,
// the memory it keeps by itself. On a server with one slot each of them queues ahead of the answer the person waits
// for. The checklist reminder goes with them: the tools it names are not listed on such a turn.
const NO_SIDE_CALLS_ENV = {
    CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "0",
    CLAUDE_CODE_ENABLE_AWAY_SUMMARY: "0",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_TODO_REMINDER_MODE: "off",
} as const;

export interface ProfileLoopTurn {
    readonly profile: HarnessProfile | undefined;
    // The window the model's server declared (TurnSpec.declaredWindow); absent, nothing is scaled to it.
    readonly window: number | undefined;
    // Whether the turn's requests go to somebody's endpoint rather than the CLI vendor's own service (a routed credential).
    readonly endpoint: boolean;
}

/** What the env below reads of a request: its profile, its declared window, and whether its credential is an endpoint's. */
export const loopTurnOf = (request: { readonly spec: Pick<TurnSpec, "harnessProfile" | "declaredWindow">; readonly credential: Pick<HarnessCredential, "kind"> }): ProfileLoopTurn => ({
    profile: request.spec.harnessProfile,
    window: request.spec.declaredWindow,
    endpoint: request.credential.kind === "routed",
});

/**
 * The env a profile adds to the CLI's, over the credential's own (harness-credentials.ts harnessEnv).
 *
 * - An endpoint turn's CLI makes no request the turn did not ask for: no telemetry, no error reports, no update check.
 * - Tool search is said off, whatever the CLI's own rule for the base URL would answer.
 * - A declared window is the CLI's window (CLAUDE_CODE_MAX_CONTEXT_TOKENS, read for a model id the CLI does not
 *   recognise, where it would otherwise assume 1M, 200k before CLI 2.1.353), and compaction starts at the profile's share of it
 *   (CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, a percentage of the window the CLI believes).
 * - One tool result is capped at the profile's share of that window.
 */
export const profileLoopEnv = ({ profile, window, endpoint }: ProfileLoopTurn) => {
    // The full profile's row asks for none of it, so its turn's env comes back empty.
    const row = profileSettings(profile);
    const full = row.basePrompt === "preset";
    const caps = capsOf(profile, window);
    return {
        ...(endpoint && !full ? QUIET_CLI_ENV : undefined),
        ...opt("ENABLE_TOOL_SEARCH", row.toolSearch === "off" ? "false" : undefined),
        ...opt("CLAUDE_CODE_MAX_CONTEXT_TOKENS", window === undefined || row.window === "known" ? undefined : String(window)),
        ...opt("CLAUDE_AUTOCOMPACT_PCT_OVERRIDE", row.compactAt === undefined ? undefined : String(Math.round(row.compactAt * 100))),
        ...caps,
        ...(row.sideCalls ? undefined : NO_SIDE_CALLS_ENV),
    };
};

/**
 * The CLI settings a profile adds on the flag layer: the skill listing's cut (a description cap of one character leaves
 * a name and an ellipsis, which is names only; the CLI drops to names by itself past the budget), and the two side
 * calls a setting switches rather than an env var.
 */
export const profileLoopSettings = (profile: HarnessProfile | undefined) => {
    const row = profileSettings(profile);
    const { descriptions, descriptionChars, windowShare } = row.skillIndex;
    const off = row.sideCalls ? undefined : (false as const);
    return {
        ...opt("skillListingMaxDescChars", descriptions === "names" ? 1 : descriptions === "capped" ? descriptionChars : undefined),
        ...opt("skillListingBudgetFraction", windowShare),
        ...opt("precomputeCompactionEnabled", off),
        ...opt("promptSuggestionEnabled", off),
    };
};
