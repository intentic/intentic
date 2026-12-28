import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import type { HeldChild } from "./child-held.js";

/* SUBAGENTS' WORK A TURN IS ABOUT TO LEAVE HELD, said back to it once at Stop. */

// Enough of the list to act on; a long list is named by its count, not re-pasted.
const NAMED_CHILDREN = 8;

const childLine = (child: HeldChild): string => `- ${child.id}${child.title === undefined ? "" : ` ("${child.title}")`}`;

// The owner's board says nothing of them (models/board/places.ts underParent), so what this turn leaves out reaches the
// owner through its reply or not at all.
const heldChildrenNote = (held: readonly HeldChild[]): string => {
    const named = held.slice(0, NAMED_CHILDREN).map(childLine);
    const rest = held.length - named.length;
    return [
        `${held.length === 1 ? "A subagent you started still holds work" : `${held.length} subagents you started still hold work`} on ${held.length === 1 ? "its branch" : "their branches"}, kept off your checkout by a land conflict:`,
        ...named,
        ...(rest > 0 ? [`- … +${rest} more`] : []),
        "The owner is not told of this; it is yours to settle. Bring the work in with merge, or say with its `alreadyIn` that you already did. If you leave any of it out and have not said so yet, say in your reply what is missing and why.",
    ].join("\n");
};

// What this module adds to the loop's hook set (agent.ts mergeHooks): one Stop matcher, or nothing.
export interface HeldChildrenHooks {
    readonly Stop?: HookCallbackMatcher[];
}

// A Stop matcher (run/agent.ts sessionHooks), for current held-child state. `held` is the turn's own
// supervisor's reading (children.ts ChildSupervisor.held); a turn that may not supervise children wires nothing.
export const heldChildrenHooks = (held: (() => readonly HeldChild[]) | undefined): HeldChildrenHooks => {
    if (held === undefined) {
        return {};
    }
    // Sent once per turn; subsequent Stop events add no notice.
    let asked = false;
    return {
        Stop: [
            {
                hooks: [
                    async (input) => {
                        if (input.hook_event_name !== "Stop" || asked) {
                            return {};
                        }
                        asked = true;
                        // The registry in memory, read now rather than when the turn began: a child settles mid-turn.
                        const children = held();
                        return children.length === 0
                            ? {}
                            : { hookSpecificOutput: { hookEventName: "Stop", additionalContext: heldChildrenNote(children) } };
                    },
                ],
            },
        ],
    };
};
