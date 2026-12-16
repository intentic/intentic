import { sandboxRef } from "@intentic/extension-api";
import { askAgentToResolve, type ResolveAsk } from "../agentActions";

// HANDING A LAND CONFLICT BACK TO ITS AGENT, from wherever it is pressed: the review's Fix, the fix it queued, the board's
// drop on Active. One way in, so a review opened after a drop on the board says the agent is on it rather than offering
// Fix again. Kept here, below the board and the review, since both press it; the review's queued fix runner
// (features/agents/review/queuedFix.ts) takes each mark down once the turn it started is over.

// Agents whose land conflict the user has handed back to them, from the press until the turn it started is over.
const askedByAgent = sandboxRef<ReadonlySet<string>>(() => new Set());

/** Whether the user has handed this agent's conflict back to it, and the turn that started is not over. */
export const askedOf = (id: string): boolean => askedByAgent.value.has(id);

/** Every agent marked as on it, for the runner that takes each mark down with the turn it started. */
export const askedAgents = (): ReadonlySet<string> => askedByAgent.value;

/** Takes an agent's mark down: the turn the ask started is over, or the press started none. */
export const forgetAsk = (id: string): void => {
    if (!askedByAgent.value.has(id)) {
        return;
    }
    const next = new Set(askedByAgent.value);
    next.delete(id);
    askedByAgent.value = next;
};

/**
 * Hands a land conflict back to its agent: marked asked on the press, unmarked once the press turns out to start no
 * turn, and otherwise until the turn it started is over. `send`: the press's own way of asking (Keep deleted commits the
 * owner's deletion first).
 */
export const handBackConflict = async (id: string, send: () => Promise<ResolveAsk> = () => askAgentToResolve(id)): Promise<ResolveAsk> => {
    askedByAgent.value = new Set(askedByAgent.value).add(id);
    let ask: ResolveAsk = { kind: `dropped` };
    try {
        ask = await send();
    } finally {
        if (ask.kind !== `sent`) {
            forgetAsk(id);
        }
    }
    return ask;
};
