import { CORE_BUILTINS } from "./harness-profile.js";
import { loopToolLists, loopTurnOf, profileBuiltins, profileLoopEnv, profileLoopSettings, turnResultCharsOf } from "./profile-loop.js";

// What a harness profile changes about the Claude Code loop itself (contract models/harness/harness-profile.ts): the built-ins
// its CLI lists, the env it starts with and the settings on its flag layer. The names are the CLI's own, read out of
// the bundled build; what this holds is which turn is given which.

// the built-ins

test("the full and the standard profile leave the CLI its whole preset of built-ins", () => {
    expect(profileBuiltins("strong", false)).toBeUndefined();
    expect(profileBuiltins("standard", false)).toBeUndefined();
    expect(profileBuiltins(undefined, true)).toBeUndefined();
    expect(loopToolLists({ spec: {}, policy: {} }, "bypassPermissions")).toEqual({});
});

// No Agent or Task, no checklist, no web tools, no notebook editor, no plan mode, no tool search: a list, so a built-in
// a later CLI adds is not offered either.
test("a lean turn's CLI lists the shell and the files, and the skill loader its index points at", () => {
    expect(CORE_BUILTINS).toEqual(["Bash", "Read", "Edit", "Write", "Glob", "Grep"]);
    expect(profileBuiltins("lean", false)).toEqual(["Bash", "Read", "Edit", "Write", "Glob", "Grep", "Skill"]);
    for (const dropped of ["Agent", "Task", "TodoWrite", "WebFetch", "WebSearch", "NotebookEdit", "EnterPlanMode", "ToolSearch"]) {
        expect(profileBuiltins("lean", false)).not.toContain(dropped);
    }
});

// A turn the person put in plan mode has to be able to hand its plan over; it still cannot enter the mode itself.
test("a lean turn in plan mode keeps the one tool that ends it", () => {
    expect(profileBuiltins("lean", true)).toEqual([...CORE_BUILTINS, "Skill", "ExitPlanMode"]);
    expect(loopToolLists({ spec: { harnessProfile: "lean" }, policy: {} }, "plan").tools).toContain("ExitPlanMode");
    expect(loopToolLists({ spec: { harnessProfile: "lean" }, policy: {} }, "bypassPermissions").tools).not.toContain("ExitPlanMode");
});

test("the policy's own allowlist rides beside the built-ins, as it was given", () => {
    expect(loopToolLists({ spec: {}, policy: { allowedTools: ["mcp__ui__ask"] } }, "default")).toEqual({ allowedTools: ["mcp__ui__ask"] });
    expect(loopToolLists({ spec: { harnessProfile: "lean" }, policy: { allowedTools: ["Read"] } }, "default")).toEqual({
        tools: ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "Skill"],
        allowedTools: ["Read"],
    });
});

// the env

test("the full profile adds nothing to the CLI's env, endpoint or not", () => {
    expect(profileLoopEnv({ profile: "strong", window: 200_000, endpoint: true })).toEqual({});
    expect(profileLoopEnv({ profile: undefined, window: undefined, endpoint: false })).toEqual({});
});

const QUIET = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_ERROR_REPORTING: "1", DISABLE_TELEMETRY: "1" } as const;

test("a standard endpoint turn runs a quiet CLI with tool search off, compacting at 85% of its declared window", () => {
    expect(profileLoopEnv({ profile: "standard", window: 64_000, endpoint: true })).toEqual({
        ...QUIET,
        ENABLE_TOOL_SEARCH: "false",
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: "64000",
        CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "85",
        // 30% of the window for one tool result: 19,200 tokens, under the CLI's own 25,000; a command's output would be
        // 76,800 characters, over its own 30,000, so that cap is left alone.
        MAX_MCP_OUTPUT_TOKENS: "19200",
        CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: "19200",
    });
});

test("a lean turn compacts at 75%, caps one tool result at 15% of the window, and makes no side calls", () => {
    expect(profileLoopEnv({ profile: "lean", window: 32_768, endpoint: true })).toEqual({
        ...QUIET,
        ENABLE_TOOL_SEARCH: "false",
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: "32768",
        CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "75",
        MAX_MCP_OUTPUT_TOKENS: "4915",
        CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: "4915",
        BASH_MAX_OUTPUT_LENGTH: "19660",
        CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "0",
        CLAUDE_CODE_ENABLE_AWAY_SUMMARY: "0",
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
        CLAUDE_CODE_TODO_REMINDER_MODE: "off",
    });
});

// Nothing is scaled to a window nobody declared, and a window large enough keeps the CLI's own caps.
test("an undeclared window scales nothing, and a large one leaves the CLI's caps alone", () => {
    expect(profileLoopEnv({ profile: "standard", window: undefined, endpoint: true })).toEqual({ ...QUIET, ENABLE_TOOL_SEARCH: "false", CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "85" });
    expect(profileLoopEnv({ profile: "standard", window: 200_000, endpoint: true })).toEqual({
        ...QUIET,
        ENABLE_TOOL_SEARCH: "false",
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: "200000",
        CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "85",
    });
});

// What cuts a result for the turn (the bridge's door, `wait`) follows the MCP cap above: under half of it at 4 characters
// a token, which the CLI hands over uncounted. A turn that keeps the CLI's own cap is left to the default ceiling.
test("a lowered MCP cap lowers the characters one result may carry, and only a lowered one", () => {
    expect(turnResultCharsOf({ harnessProfile: "lean", declaredWindow: 32_768 })).toBe(9_436);
    expect(turnResultCharsOf({ harnessProfile: "standard", declaredWindow: 64_000 })).toBe(36_864);
    expect(turnResultCharsOf({ harnessProfile: "standard", declaredWindow: 200_000 })).toBeUndefined();
    expect(turnResultCharsOf({ harnessProfile: "lean" })).toBeUndefined();
    expect(turnResultCharsOf({ harnessProfile: "strong", declaredWindow: 32_768 })).toBeUndefined();
});

// A role card can put a first-party turn on a smaller profile; the vendor's own service keeps the CLI's reporting.
test("a turn that is not an endpoint's keeps the CLI's own reporting, whatever its profile", () => {
    const env = profileLoopEnv({ profile: "lean", window: undefined, endpoint: false });

    expect(Object.keys(env)).not.toContain("DISABLE_TELEMETRY");
    expect(env).toMatchObject({ ENABLE_TOOL_SEARCH: "false", CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "75", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
});

test("only a routed credential is an endpoint's: the free trial and a signed-in Claude are not", () => {
    const spec = { harnessProfile: "lean" as const, declaredWindow: 40_000 };

    expect(loopTurnOf({ spec, credential: { kind: "routed" } })).toEqual({ profile: "lean", window: 40_000, endpoint: true });
    expect(loopTurnOf({ spec, credential: { kind: "trial" } }).endpoint).toBe(false);
    expect(loopTurnOf({ spec: {}, credential: { kind: "claude-oauth" } })).toEqual({ profile: undefined, window: undefined, endpoint: false });
});

// the settings

test("the skill listing is whole on the full profile, capped on standard, names within 2% of the window on lean", () => {
    expect(profileLoopSettings("strong")).toEqual({});
    expect(profileLoopSettings(undefined)).toEqual({});
    expect(profileLoopSettings("standard")).toEqual({ skillListingMaxDescChars: 200, skillListingBudgetFraction: 0.05 });
    // One character of description is a name and an ellipsis; the two side calls a setting switches go with it.
    expect(profileLoopSettings("lean")).toEqual({
        skillListingMaxDescChars: 1,
        skillListingBudgetFraction: 0.02,
        precomputeCompactionEnabled: false,
        promptSuggestionEnabled: false,
    });
});
