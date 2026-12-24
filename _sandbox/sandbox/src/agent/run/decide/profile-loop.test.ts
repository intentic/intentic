import { CORE_BUILTINS } from "./harness-profile.js";
import { loopToolLists, loopTurnOf, profileLoopEnv, turnResultCharsOf } from "./profile-loop.js";

// What a harness profile changes about the Claude Code loop itself (contract models/harness/harness-profile.ts): the
// built-ins its CLI lists and the env it starts with.

// A turn the person put in plan mode has to be able to hand its plan over; it still cannot enter the mode itself.
test("a lean turn lists the shell, the files and the skill loader, and in plan mode the one tool that ends it", () => {
    const listed = (mode: "plan" | "bypassPermissions") => loopToolLists({ spec: { harnessProfile: "lean" }, policy: { allowedTools: ["Read"] } }, mode);
    expect(listed("bypassPermissions")).toEqual({ tools: [...CORE_BUILTINS, "Skill"], allowedTools: ["Read"] });
    expect(listed("plan").tools).toEqual([...CORE_BUILTINS, "Skill", "ExitPlanMode"]);
    expect(loopToolLists({ spec: {}, policy: {} }, "plan")).toEqual({});
});

const envOf = (profile: "strong" | "standard" | "lean", window: number | undefined, endpoint = true) => profileLoopEnv({ profile, window, endpoint });

test("a smaller profile's env scales one result to the declared window, and nothing to a window nobody declared or a large one", () => {
    // 15% of the window for one tool result.
    expect(envOf("lean", 32_768)).toMatchObject({ CLAUDE_CODE_MAX_CONTEXT_TOKENS: "32768", MAX_MCP_OUTPUT_TOKENS: "4915", CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: "4915", BASH_MAX_OUTPUT_LENGTH: "19660" });
    // 30%: 19,200 tokens is under the CLI's own 25,000; a command's output would be 76,800 characters, over its own 30,000.
    expect(envOf("standard", 64_000)).toMatchObject({ MAX_MCP_OUTPUT_TOKENS: "19200" });
    expect(envOf("standard", 64_000)).not.toHaveProperty("BASH_MAX_OUTPUT_LENGTH");
    for (const env of [envOf("standard", undefined), envOf("standard", 200_000)]) {
        expect(Object.keys(env).filter((key) => key.includes("OUTPUT"))).toEqual([]);
    }
    expect(envOf("strong", 200_000)).toEqual({});
});

// A role card can put a first-party turn on a smaller profile; the vendor's own service keeps the CLI's reporting.
test("an endpoint's turn runs a quiet CLI, and a signed-in Claude's keeps its reporting, whatever its profile", () => {
    const spec = { harnessProfile: "lean" as const, declaredWindow: 40_000 };
    expect(profileLoopEnv(loopTurnOf({ spec, credential: { kind: "routed" } }))).toHaveProperty("DISABLE_TELEMETRY", "1");
    expect(profileLoopEnv(loopTurnOf({ spec, credential: { kind: "claude-oauth" } }))).not.toHaveProperty("DISABLE_TELEMETRY");
});

// What cuts a result for the turn (the bridge's door, `wait`) follows the MCP cap above: under half of it at 4 characters
// a token, which the CLI hands over uncounted. A turn that keeps the CLI's own cap is left to the default ceiling.
test("a lowered MCP cap lowers the characters one result may carry, and only a lowered one", () => {
    expect(turnResultCharsOf({ harnessProfile: "lean", declaredWindow: 32_768 })).toBe(9_436);
    expect(turnResultCharsOf({ harnessProfile: "standard", declaredWindow: 200_000 })).toBeUndefined();
    expect(turnResultCharsOf({ harnessProfile: "lean" })).toBeUndefined();
});
