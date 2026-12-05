import { readdirSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { estimateTokens } from "@intentic/base/format";
import { BUILTIN_SKILLS_ROOT } from "../../../store/loaded-skills.js";
import { LEAN_PROMPT, turnPromptPlacement } from "../system-prompt.js";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";

// The base prompt of a turn on the lean harness profile, and of a window too small for the loop's own
// (contract models/harness/harness-profile.ts, window/context-trim.ts). It is the whole of what such a turn is told about this
// product, so it is held to its size and to the truth: a command it names that the image lacks sends a small model
// looking for something that is not there.

// The design's ceiling for the lean base prompt.
const LEAN_PROMPT_TOKENS = 600;

test("the lean prompt stays under 600 tokens", () => {
    expect(estimateTokens(LEAN_PROMPT)).toBeLessThanOrEqual(LEAN_PROMPT_TOKENS);
    // And is not a stub: it carries the rules, the CLIs and the pointer.
    expect(estimateTokens(LEAN_PROMPT)).toBeGreaterThan(250);
});

// The sandbox's own CLIs, as the image ships them (Dockerfile copies bin/ onto PATH).
const SHIPPED = new Set(readdirSync(join(packageRoot(import.meta.url), "bin")));
// What the image installs beside them, which the prompt may name as a command to run.
const TOOLCHAIN = new Set(["rg"]);

// Every `name` the prompt puts in backticks is a command it tells the model to run, or a flag of one.
const named = [...LEAN_PROMPT.matchAll(/`([^`]+)`/gu)].map((match) => match[1] ?? "");

test("every command the lean prompt names is in the image", () => {
    const commands = named.filter((name) => !name.startsWith("-"));

    expect(commands).toEqual(["rg", "agents", "secrets", "capabilities", "environment", "diagnostics"]);
    expect(commands.filter((name) => !SHIPPED.has(name) && !TOOLCHAIN.has(name))).toEqual([]);
});

test("the lean prompt points at the intentic skill for everything it leaves out", () => {
    expect(LEAN_PROMPT).toContain(`${BUILTIN_SKILLS_ROOT}/intentic/SKILL.md`);
});

// Imperative: a rule a line, none of them a paragraph.
test("the lean prompt is short lines, not paragraphs", () => {
    expect(LEAN_PROMPT.split("\n").filter((line) => line.length > 170)).toEqual([]);
});

// where it goes

const ROLE = "## Who this turn is acting as\n\nposter";
const RULES = "## Workspace rules\n\nNever push to main.";
const LEAN = { guidance: true, base: true };

test("it replaces the base where the runtime lets it, the role and the owner's rules after it", () => {
    const replacing = capabilitiesOf("claude", "native");

    expect(turnPromptPlacement({ capabilities: replacing, mode: "intentic", systemPrompt: "", roleNote: ROLE, memoryNote: RULES, trim: LEAN })).toEqual({
        systemPrompt: `${LEAN_PROMPT}\n\n${ROLE}\n\n${RULES}`,
    });
});

test("it is appended where the runtime can only add, and never displaces the owner's own prompt", () => {
    const appending = { ...capabilitiesOf("claude", "native"), instructions: "append" as const };

    expect(turnPromptPlacement({ capabilities: appending, mode: "intentic", systemPrompt: "", memoryNote: RULES, trim: LEAN })).toEqual({
        systemAppend: `${LEAN_PROMPT}\n\n${RULES}`,
    });
    // `custom` wins over a trim: the owner's words are not this product's to shorten.
    expect(turnPromptPlacement({ capabilities: appending, mode: "custom", systemPrompt: "Be brief.", roleNote: ROLE, memoryNote: RULES, trim: LEAN })).toEqual({
        systemAppend: `Be brief.\n\n${RULES}`,
    });
});
