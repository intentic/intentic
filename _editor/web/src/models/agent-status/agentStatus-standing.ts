import type { AgentStanding } from "@intentic/sandbox-contract/models/agent-standing";

// Every projection of a fleet agent's state (lane, attention label, drill-in verb, glyphs) lives in the contract
// (@intentic/sandbox-contract/models/agent-standing.ts) since 2026-10-16, so the daemon counts what needs the person by the
// same rules (its `agents.attention`, the desktop app's status bar). Re-exported here, where every surface of the editor
// has always imported it; what stays below is the editor's own: a card's standing copied for a tab or another window,
// and the auto-land default.
export { goesBySelf } from "@intentic/sandbox-contract/schemas/agent-next";
export {
    limited,
    memoryHeld,
    limitClosed,
    conflictIsYours,
    watching,
    promptHeldJob,
    unregistered,
    turnInFlight,
    endingOf,
    endingByHand,
    turnWorking,
    writingNow,
    landBroken,
    blocked,
    awaitingUser,
    onlyOwnerCanAnswer,
    heardByParent,
} from "@intentic/sandbox-contract/models/agent-standing";
export type { ClientAgentStatus, AgentStanding, EndingByHand } from "@intentic/sandbox-contract/models/agent-standing";

// A card's standing on its own, carried where a whole card can't go (a chat tab, a summons to another window):
// every field `laneOf` reads and nothing else, with absent ones left out rather than spelled as undefined, since
// this is persisted and posted between windows.
export const standingFrom = (agent: AgentStanding): AgentStanding => {
    const copy: AgentStanding = {
        status: agent.status,
        // Copied, not referenced: this outlives the roster entry it was read from, in a tab and in storage.
        attention: { ...agent.attention },
        watches: agent.watches,
        awaitingWake: agent.awaitingWake,
        conflictCauses: agent.conflictCauses,
        failureCode: agent.failureCode,
        limitResetsAt: agent.limitResetsAt,
        limitHeld: agent.limitHeld,
        // A job at a prompt holds the card's lane (heldByPrompt).
        jobs: agent.jobs,
        // What it started that still works on (supervising): a run going, or children live, keeps the lane Active.
        scriptRuns: agent.scriptRuns?.length ? agent.scriptRuns : undefined,
        subagents: agent.subagents?.running ? { running: agent.subagents.running } : undefined,
        landFailure: agent.landFailure,
        board: agent.board && { lane: agent.board.lane, why: agent.board.why },
        next: agent.next,
    };
    return Object.fromEntries(Object.entries(copy).filter(([, value]) => value !== undefined)) as unknown as AgentStanding;
};

// Whether a clean turn's work lands by itself, folding the agent's own override, the sandbox default, and the
// schema default (off) into one answer every surface must agree on. Takes plain values rather than reaching for
// stores; this module is a leaf.
export const effectiveAutoLand = (agent: { readonly autoLand?: boolean } | undefined, sandboxDefault: boolean | undefined): boolean =>
    agent?.autoLand ?? sandboxDefault ?? false;
