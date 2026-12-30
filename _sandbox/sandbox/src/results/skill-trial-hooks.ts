import type { HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { skillsLoadedBy } from "../store/skills/skill-uses.js";

// How the Claude Code loop goes without a skill under test (skill-trials.ts): the call that would load it is refused before
// it runs, by whichever tool it is asked for.

// The tools a skill is read with on this loop, by the kinds skillsLoadedBy reads: its own, and the two that open files.
const KIND = { Skill: "other", Read: "read", Bash: "execute" } as const;
const isReader = (name: string): name is keyof typeof KIND => Object.hasOwn(KIND, name);

const field = z.string().optional().catch(undefined);
const ReaderInputSchema = z.object({ command: field, file_path: field }).catch({});

export const heldOutRefusal = (skills: readonly string[]): string => {
    const [names, are] = [skills.join(" and "), skills.length === 1 ? "skill is" : "skills are"];
    return `The ${names} ${are} held out of this conversation: the owner is testing whether the work comes out better with it, and half the conversations that reach for it go without. Nothing in this call ran. Its text is not to be read another way in this conversation.`;
};

/** The skills one call would load, off its input as the loop's hook has it. */
const loads = (tool: keyof typeof KIND, input: unknown): string[] => {
    const { command, file_path: file } = ReaderInputSchema.parse(input);
    return skillsLoadedBy({ name: tool, category: KIND[tool], target: command ?? file, input: tool === "Skill" ? JSON.stringify(input) : undefined });
};

export const skillTrialHooks = (heldOut: (skills: readonly string[]) => Promise<readonly string[]>) =>
    ({
        PreToolUse: [
            {
                matcher: Object.keys(KIND).join("|"),
                hooks: [
                    async (input) => {
                        if (input.hook_event_name !== "PreToolUse" || !isReader(input.tool_name)) {
                            return {};
                        }
                        const held = await heldOut(loads(input.tool_name, input.tool_input));
                        return held.length === 0
                            ? {}
                            : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: heldOutRefusal(held) } };
                    },
                ],
            },
        ],
    }) satisfies Partial<Record<HookEvent, HookCallbackMatcher[]>>;
