import type { GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import { supervisorOf } from "../../../auth/principal.js";
import type { PersistedAgent } from "../../../conversations/registry/agents-store.js";

// Whether a turn is told to proceed without asking (guidance.ts `proceed`): the conversation's own answer, else the
// nearest answer up the conversations that started it, else the owner's guardrails (`agents.questions`: allow proceeds,
// ask stops to ask as before; docs/architecture/guardrails.md). A child inherits its parent's answer this way, read as
// each of its turns is planned, so a parent switched on for the night carries its subagents with it without a word in
// their prompts and without its spawn path copying anything.
// (2026-12-02) The sandbox-wide answer was settings.json `proceedWithoutAsking`, off by default; the guardrails replaced
// it, and Comfort, where every sandbox starts, proceeds. The setting is no longer read.

type Entry = Pick<PersistedAgent, "postures" | "identity">;

// Further up than any nesting the sandbox allows (SUBAGENT_DEPTH), so a loop in the records cannot hold a turn.
const MAX_HOPS = 16;

export const proceedsWithoutAsking = (
    // What the owner's guardrails answer for `agents.questions` now.
    questions: GuardrailRule,
    entry: Entry | undefined,
    entryOf: (id: string) => Entry | undefined,
): boolean => {
    let current = entry;
    for (let hop = 0; current !== undefined && hop < MAX_HOPS; hop += 1) {
        if (current.postures.proceed !== undefined) {
            return current.postures.proceed;
        }
        const parent = supervisorOf(current.identity);
        current = parent === undefined ? undefined : entryOf(parent);
    }
    return questions === "allow";
};
