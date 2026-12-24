import { failureTraitsOf } from "../../policy/failure-codes.js";
import type { BoardWhy } from "../../schemas/agent-board.js";
import { goesBySelf } from "../../schemas/agent-next.js";
import type { AgentAttention } from "../../schemas/agents.js";
import { type AgentStanding, blocked, conflictIsYours, heldByPrompt, landBroken, limited, memoryHeld } from "../agent-standing.js";

// WHY A CARD WAITS WHERE IT DOES, as its corner says it. The daemon runs this over what it knows of a conversation and sends
// the answer with the card's place (places.ts placesOf, AgentSummary.board); a client runs it only for what the daemon has
// not said: a press still on its way, a card of its own, a sandbox older than the field.

// The rank a card leads by, most urgent ask first. A setup outranks a question: parked on work only the user can do. A
// credential release sits above a question, below a setup: it blocks outright like a setup but is a yes or no rather than a
// decision to read. A permission is the most routine and cheapest park to clear: a plan, a spend or a setup wants reading
// first. What the last turn left open comes last, since nothing waits mid-turn.
const ATTENTION_RANK = [
    "plan",
    "capability",
    "need",
    "credential",
    "question",
    "permission",
    "conflict",
    "leftOpen",
] as const satisfies readonly (keyof AgentAttention)[];

/**
 * The flag this card leads with, read once so its word and its press are always about the same park. Raised flags are
 * checked before the `conflict` status; a live park with someone waiting outranks a fact about where work came to rest.
 */
export const leadingPark = (agent: AgentStanding): keyof AgentAttention | undefined =>
    ATTENTION_RANK.find((flag) => agent.attention[flag]) ?? (agent.status === "conflict" ? "conflict" : undefined);

/** Why the card waits: the daemon's word where the card carries it, else the rule's. */
export const whyOf = (agent: AgentStanding): BoardWhy => agent.board?.why ?? whyByRule(agent);

const whyByRule = (agent: AgentStanding): BoardWhy => {
    if (limited(agent)) {
        return "limit";
    }
    // Held, not failed. Once something carries it on (sent when memory frees, or booked for later) the hold is answered, and
    // the corner says when it goes instead.
    if (memoryHeld(agent) && !goesBySelf(agent)) {
        return "held";
    }
    const park = leadingPark(agent);
    if (park !== undefined) {
        // The half of a refused land's report the reader can act on, where only their own edits block it.
        return park === "conflict" && conflictIsYours(agent) ? "edits" : park;
    }
    // A land that broke says so rather than "Error": the turn itself finished, and its work is what is stuck.
    if (landBroken(agent)) {
        return "couldntLand";
    }
    // Before the endings: the turn ended cleanly, and what holds the card is a command it left at a prompt.
    if (heldByPrompt(agent)) {
        return "needsInput";
    }
    // An ending something carries on names no reason: the card is Active, and its corner says when it goes ("Scheduled"),
    // where "Error" beside a clock already counting to the send read as a fault nobody had dealt with. Not a Stop still
    // unwinding, which rests in Attention whatever waits behind it (blocked).
    if (goesBySelf(agent) && !blocked(agent)) {
        return "none";
    }
    switch (agent.status) {
        case "error":
            return failureTraitsOf(agent.failureCode) === undefined ? "error" : "failure";
        // A send refused before it became an agent: this browser's own card, which names it by its status.
        case "failed":
            return "error";
        case "interrupted":
        case "stopping":
        case "stopped":
            return agent.status;
        // A park no flag names: a browser or a terminal hand-off. Last, once nothing more specific applies.
        case "awaiting":
            return "waitingOn";
        default:
            return "none";
    }
};
