import { forkablePrompt, intenticPromptOf, missedCuts } from "./intentic-prompt.js";

// Shaped like the CLI's own variants: the identity line as its own block, a paragraph whose two IMPORTANT lines are two
// rules, and sections whose subheadings do not end them.
const PRESET = [
    "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
    "\nYou are an agent working with the user toward their goals, using your own judgment along the way.",
    "IMPORTANT: Assist with authorized security testing, defensive security, CTF challenges.\nIMPORTANT: You must NEVER generate or guess URLs.",
    "# Harness\n - Text you output outside of tool use is displayed as markdown.\n - Reference code as `file_path:line_number`.",
    "When you use a pronoun for someone, use they/them.",
    "For actions that are hard to reverse, confirm first.",
    "# auto memory",
    "You have a persistent, file-based memory system.",
    "## Types of memory\nuser, feedback, project.",
    "# Environment\n - The most recent Claude models are the Claude 5 family.",
    "# Context management\nWhen the conversation grows long, the context is summarized.",
    "<total_tokens>15000000 tokens left</total_tokens>",
].join("\n\n");

// The CLI prefixes its identity line to a string prompt itself, and a cut section ends at the next heading of its own level.
test("the preset loses exactly what Intentic replaces, and keeps the rest word for word", () => {
    expect(intenticPromptOf(PRESET)).toBe(
        [
            // The security line goes; the rule it shares a paragraph with is a different one and stays.
            "IMPORTANT: You must NEVER generate or guess URLs.",
            "# Harness\n - Text you output outside of tool use is displayed as markdown.\n - Reference code as `file_path:line_number`.",
            "For actions that are hard to reverse, confirm first.",
            "# Context management\nWhen the conversation grows long, the context is summarized.",
            "<total_tokens>15000000 tokens left</total_tokens>",
        ].join("\n\n"),
    );
});

test("a preset with nothing for a cut names that cut, and one with everything names none", () => {
    expect(missedCuts(PRESET)).toEqual([]);
    const reworded = PRESET.replace("When you use a pronoun", "Use they/them").replace("# Environment", "# Setting");
    expect(missedCuts(reworded)).toEqual(["When you use a pronoun", "# Environment"]);
});

// A custom prompt forked from a built-in one goes to every runtime as written: the CLI's budget line would ride along.
test.each([
    ["at the end", "A\n\nB\n\n<total_tokens>1 tokens left</total_tokens>"],
    ["at the start", "<total_tokens>1 tokens left</total_tokens>\n\nA\n\nB"],
    ["in between", "A\n\n<total_tokens>1 tokens left</total_tokens>\n\nB"],
])("the copy offered to fork loses the CLI's budget line %s, and nothing else", (_where, text) => {
    expect(forkablePrompt({ text, version: "2.1.0" })).toEqual({ text: "A\n\nB", version: "2.1.0" });
});
