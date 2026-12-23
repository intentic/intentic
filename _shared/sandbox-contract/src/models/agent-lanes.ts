import type { AgentAttention } from "../schemas/agents.js";
import type { FleetLane } from "../schemas/agent-board.js";
import { goesBySelf } from "../schemas/agent-next.js";
import { parentOf } from "./agent-starter.js";
import {
    type AgentStanding,
    blocked,
    heardByParent,
    onlyOwnerCanAnswer,
    personsSession,
    supervising,
    turnInFlight,
    watching,
} from "./agent-standing.js";

// The lane every surface files one conversation in, and when what a conversation riding under another card stopped on is
// the reader's to answer. models/board/places.ts puts a whole fleet together by them.

// Whether what a child agent stopped on is the reader's to answer rather than its parent's, given the lanes both stand
// in and when the parent last moved. An ask only the owner can answer always is; anything else it stopped on (a spent
// allowance, a failure, a stop, a question, a land conflict) is its parent's news while the parent supervises, and the
// reader's once it no longer does: nothing running there to hear it and nothing armed to wake it, which is a parent out
// of Active. That holds only until the parent moves past it (heardByParent). After that the stop is the family's
// history, drawn in the tray, and no longer something the reader owes a press. The sandbox draws the same line for a
// child's land news (subagents/child-lands.ts): the parent's while it has a live turn, the owner's after. A fresh
// session a person opened is the exception: its parent never supervises it (nothing it does is reported there), so
// whatever it stops on is the reader's from the start, through its parent's card, however busy the parent is. `family`
// describes the child's supervisor (supervisorIdOf), which for one an orchestrator opened with `freshOf` is that agent,
// not the origin whose card it rides: a review the orchestrator cancelled and replaced is its news, not the reader's.
export const callsOwner = (
    child: AgentStanding & { readonly updatedAt: number },
    family: { readonly child: FleetLane; readonly parent: FleetLane; readonly parentAt: number },
): boolean =>
    onlyOwnerCanAnswer(child) ||
    (family.child === "attention" && (family.parent !== "active" || personsSession(child)) && !heardByParent(child, family.parentAt));

// The conversation that supervises a child: the agent that opened a fresh session with `freshOf` (`fresh.by`), else the
// one that spawned it. Its lane and clock are what callsOwner weighs a child's stop against. The card a child rides is
// still its recorded parent's (`startedBy`), which for such a session is the origin whose work it lands into.
export const supervisorIdOf = (agent: { readonly startedBy?: string | undefined; readonly fresh?: AgentStanding["fresh"] }): string | undefined =>
    agent.fresh?.by ?? parentOf(agent.startedBy);

// Whether an automation's earlier run, riding the card of its latest (agent-stack.ts), calls the reader through that card.
// Nothing supervises a run, so unlike a child's stop (callsOwner) its stop is nobody else's news: what only the reader can
// give always calls, and any other stop calls until a later run of the same automation has moved since (`headAt`, its
// movedAt), which is the automation's own account of whether the trouble still stands: a run that failed at 02:30 behind
// one that went through at 02:40 is history in the tray, and one that failed behind a run failing the same way is news on
// the card already. An extension's run has no later run to answer for it (`headAt` undefined, agent-stack.ts
// laterRunAnswers): its stop calls until somebody deals with it.
export const runCallsOwner = (
    run: AgentStanding & { readonly updatedAt: number },
    stack: { readonly run: FleetLane; readonly headAt: number | undefined },
): boolean => onlyOwnerCanAnswer(run) || (stack.run === "attention" && (stack.headAt === undefined || !heardByParent(run, stack.headAt)));

// Nothing owed to the user. The one "no attention" block in the app: a client-only card has no daemon account of
// what a turn asked, and two copies of this would let two surfaces place the same conversation differently.
export const NO_ATTENTION: AgentAttention = {
    plan: false,
    question: false,
    permission: false,
    capability: false,
    credential: false,
    conflict: false,
};

/** The lane a conversation's own standing files it in: the daemon's word where the card carries it, else the rule's. */
export const laneOf = (agent: AgentStanding): FleetLane => agent.board?.lane ?? laneByRule(agent);

// The lane projection every surface must agree with (see the header). Pure reading of the state machine:
// "finished" needs no explicit timer since auto-land already flips a cleanly-completed turn to landed/idle within
// ms, and any follow-up message moves the card back to active. Unread stays a badge, not a lane.
const laneByRule = (agent: AgentStanding): FleetLane => {
    // A spent allowance nothing carries on reaches Attention through `blocked` alone, no branch of its own, and ahead
    // of the `watching` branch below: a watch is the agent's own plan for waiting, a spent allowance an obstacle in
    // the way of it, and a watch firing into a shut window runs nothing (turn-admission.ts holds its words back).
    if (blocked(agent) || agent.status === "awaiting" || agent.status === "conflict") {
        return "attention";
    }
    // Settled from the press, ahead of the in-flight check below, rather than routed through Active: a waved-away turn
    // is one the user is already done with (unlike `stopping`, which rests in Attention).
    if (agent.status === "dismissing") {
        return "finished";
    }
    // `resuming` is why in-flight must outrank the settled readings below: without this order the card would drop
    // into Finished for the seconds a credential takes to re-mint, then climb back out. A land spends no model and must
    // end in the lane it was pressed in, so it reads on below as the card at rest does: Finished, or Active for a parent
    // whose subagents still work.
    if ((turnInFlight(agent) && agent.status !== "landing") || agent.status === "draft") {
        return "active";
    }
    // An armed watch is Active, not Finished: nothing is running, but the conversation restarts itself later, and
    // filing it Finished would announce as over work that resumes at 3am. Active rather than Attention since nothing
    // is owed by the user. Checked after the in-flight readings: an agent that armed a watch and is now running again
    // is running.
    if (watching(agent)) {
        return "active";
    }
    // Whatever carries it on by itself (`next`: a held turn re-run or moved, a send once memory frees, messages booked
    // for a time or another agent's land) is Active: filing it Finished would announce as over work that resumes or has
    // not started yet. An ending it answers reached here because `blocked` let it through on the same reading.
    if (goesBySelf(agent)) {
        return "active";
    }
    // A parent whose own turn ended while what it started works on (a workflow run, a spawned child still running or
    // still waiting to start) is woken by their reports, so the same holds: Finished would call over an orchestration
    // that is half done. The board already lifted a family into Active for a child conversation running under it
    // (childFold), but a workflow between agents and a child not yet started are no card, so nothing lifted it.
    if (supervising(agent)) {
        return "active";
    }
    // `landed`/`idle`/`ready` all finish here: `ready` is work held on the branch because auto-land is off, still
    // finished rather than attention since nothing is failing. `resumed` lands here too: nothing running, nothing
    // owed.
    return "finished";
};
