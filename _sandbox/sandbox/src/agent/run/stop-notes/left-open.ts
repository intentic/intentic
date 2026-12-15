import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";

/* WORK A TURN'S CLOSING MESSAGE LEAVES OPEN, said back to it once at Stop.

   2026-12-15, after avenue-p5mz closed on "## Still open" with two items it could have fixed. One was a bug it had already
   started fixing and dropped because the fix touched a shared event schema ("rare enough not to justify that reach"). The
   other was a subagent's "found but not fixed: … that belongs to `_tools/testing`", passed on unchanged. Neither was a
   matter of budget or effort: the turn ran at xhigh with no budget line and no compaction. Across the 750 conversations of
   the two weeks before, 65 closed on a section like that ("Still open", "Not fixed", "Left for you", "Follow-ups"). The
   reasons given were mostly that the work predated the change, sat in another package, or needed a shared schema, style
   or contract changed, and the owner spent at least five turns saying "continue on still open". The guidance says that
   such work is part of the task (prompt/guidance.ts `finish`). This hook catches the moment a turn writes the list anyway,
   and asks it to finish what is on it.

   Once per turn, like the checklist note beside it (checklist-close.ts): the second Stop is the model's answer, and asking
   again would make the note a gate. Only a section's label is read, not its items, so an item left open for a real
   reason costs the turn one short answer. */

// A label opening a line, as headings, bold leads and list leads write it: "## Still open", "**Not fixed:**",
// "- **Left for you**", "Still open, as the hook says: …". Not "Not verified": what a turn did not check is a different
// report, and the closing message should keep saying it.
const LEFT_OPEN =
    /^[ \t]*(?:#{1,6}[ \t]+|[-*+][ \t]+|\d+\.[ \t]+)?(?:\*\*|__)?(still open|still to do|not (?:yet )?(?:done|fixed|covered|addressed|built)|found but not fixed|left (?:open|as is|for (?:you|later))|what(?:'|’)?s (?:still )?left|what is (?:still )?left|remaining (?:work|items|issues|gaps)|follow-?ups?|worth doing next|out of scope|deferred|known gaps?|open items)(?![\w-])/gimu;

// Enough labels to name what was seen; a closing message rarely has more than two sections of this kind.
const NAMED_LABELS = 3;

/** The labels in a closing message that leave work open, each once, as the message spelled them. */
export const leftOpenLabels = (message: string): string[] => {
    const seen = new Map<string, string>();
    for (const match of message.matchAll(LEFT_OPEN)) {
        const label = match[1] ?? "";
        const key = label.toLowerCase().replace(/’/gu, "'");
        if (!seen.has(key)) {
            seen.set(key, label);
        }
    }
    return [...seen.values()];
};

const quoted = (labels: readonly string[]): string =>
    labels
        .slice(0, NAMED_LABELS)
        .map((label) => `"${label}"`)
        .join(", ");

/** What the turn is told: what it wrote, what the owner wants instead, the only reasons that hold, and how to close. */
export const leftOpenNote = (labels: readonly string[]): string =>
    `Your closing message leaves work open (${quoted(labels)}). The owner wants the job done, not a list of what is left ` +
    "of it. Before you stop, finish each item there that you can finish yourself: a bug or failing test you found, the " +
    "same flaw in a second place, a doc left stale. That it predates your change, sits in another package or needs a " +
    "shared schema, style or contract changed is no reason to leave it. Keep an item open only where it needs what only " +
    "a person can give (a destructive or outward-facing step, a credential, a machine or account you cannot reach, a " +
    "choice that is genuinely theirs), another conversation or CI's fix agent already has it, or it lies outside the " +
    "folders your checkout holds. Then close again with what you finished and, for each item still open, which of " +
    "those holds. This is said once.";

// What this module adds to the loop's hook set (claude-code-runner.ts sessionHooks): one Stop matcher.
export interface LeftOpenHooks {
    readonly Stop: HookCallbackMatcher[];
}

/** A Stop matcher (claude-code-runner.ts sessionHooks): reads the closing message the SDK hands the Stop, and says the
 *  note once where it leaves work open. Never a failed Stop and never a block: the model continues on the context. */
export const leftOpenHooks = (): LeftOpenHooks => {
    // Once per turn; a closure per turn, like every other memory in this hook set.
    let asked = false;
    return {
        Stop: [
            {
                hooks: [
                    async (input) => {
                        if (input.hook_event_name !== "Stop" || asked) {
                            return {};
                        }
                        const labels = leftOpenLabels(input.last_assistant_message ?? "");
                        if (labels.length === 0) {
                            return {};
                        }
                        asked = true;
                        return { hookSpecificOutput: { hookEventName: "Stop", additionalContext: leftOpenNote(labels) } };
                    },
                ],
            },
        ],
    };
};
