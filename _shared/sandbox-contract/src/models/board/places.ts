import type { AgentSummary } from "../../schemas/agents.js";
import type { AutomationApproval } from "../../schemas/automations.js";
import type { BoardPlace, BoardRide, FleetLane } from "../../schemas/agent-board.js";
import { type AudienceFacts, heardBy, type Reader } from "../../schemas/agent-people.js";
import { callsOwner, laneOf, runCallsOwner, supervisorIdOf } from "../agent-lanes.js";
import { laterRunAnswers, movedAt, runStackOf, type StackMember, stackHeads } from "../agent-stack.js";
import { type AgentStanding, heardByParent, personsSession, turnWorking, unregistered } from "../agent-standing.js";
import { parentOf } from "../agent-starter.js";
import { whyOf } from "./why.js";

// A FLEET ON ONE BOARD: where each card belongs, whose card it rides under, and what of it all calls the person. The daemon
// runs it over its roster and sends each card's answer with the card (`placesOf`, AgentSummary.board); a client runs it
// only for what the daemon has not said: a draft, a press still on its way, a sandbox older than the field.

// Most urgent first: a family's card stands in the most urgent lane any of it asks for.
const URGENCY = { attention: 0, active: 1, finished: 2 } as const satisfies Record<FleetLane, number>;
export const moreUrgent = (a: FleetLane, b: FleetLane): FleetLane => (URGENCY[b] < URGENCY[a] ? b : a);

// Enough of a fleet's agent to say where its card belongs; a FleetAgent, a roster AgentSummary and a test literal all fit.
export type PlacedAgent = AgentStanding &
    StackMember &
    Pick<AgentSummary, "landedPresence" | "archivedAt" | "runner"> & {
        readonly startedBy?: string | undefined;
        // Whether this reader's own composer holds words for it, which no daemon can say of every reader at once.
        readonly unsent?: boolean | undefined;
    };

// Landed work the workspace no longer holds; the card offers Land again, not a receipt. Not when an agent took it out,
// which was its doing on purpose, so the card offers nothing to put back (agentStatus.landedAway), nor when somebody
// pressed Undo on it: Land again is there, but nothing is owed (2026-12-31).
export const finishedNeedsReland = ({ landedPresence }: Pick<PlacedAgent, "landedPresence">): boolean =>
    landedPresence !== undefined && landedPresence.present < landedPresence.landed && landedPresence.removedBy?.kind !== "agent" && landedPresence.undone !== true;

// Words left in a child's composer give it a card of its own, except a fresh session's: it rides the work it was opened on
// (which an editor holds from the press that opened it) with the person's words in its composer, which is its ordinary
// state rather than a press a row cannot carry.
const heldByWords = (agent: PlacedAgent): boolean => agent.fresh === undefined && agent.unsent === true;

// Whether a land this conversation owes, or has under way, is the owner's to press. A spawned child's is not: its work goes
// into its parent's checkout and reaches the owner's tree through the parent's one land (the sandbox's land-target.ts), so
// "Land now" on it would only move files between two agents. Drawn on cards of their own, sixteen finished children of one
// orchestrator stood in Finished asking for exactly that, and slid back under it once pressed (2026-12-22). A parent on a
// runner is the exception the sandbox makes too: its checkout is on another machine, so its children land on the owner's
// tree under the owner's rules. An automation's or an extension's earlier run has no parent, only a later run whose card it
// rides, and its work is the owner's to take.
const ownerLands = (agent: PlacedAgent, card: Pick<PlacedAgent, "runner">): boolean => parentOf(agent.startedBy) === undefined || card.runner !== undefined;

/**
 * A child as its parent's card weighs it: without its refused or broken land, where that land goes into the parent's
 * checkout (ownerLands). Settling it is the parent's work, not the reader's: the sandbox tells the parent whoever started
 * the turn (subagents/child-report.ts), again as the parent's own turn ends (held-children-close.ts), and what the parent
 * leaves out it says in its reply. So a parent that finished is finished, whatever its children's branches still hold. On
 * 2026-12-26 one that had brought a child's work in by hand and landed it stood in Attention under that child's "Land
 * conflict", which nobody owed anything. A session a person opened on the work is theirs, its land with it.
 */
export const underParent = <Agent extends PlacedAgent>(agent: Agent, parent: Pick<PlacedAgent, "runner">): Agent => {
    const landStopped = agent.status === "conflict" || agent.attention.conflict || agent.landFailure !== undefined;
    if (!landStopped || ownerLands(agent, parent) || personsSession(agent)) {
        return agent;
    }
    // Its own place on the board was read with that land in it.
    return { ...agent, status: agent.status === "conflict" ? "idle" : agent.status, attention: { ...agent.attention, conflict: false }, landFailure: undefined, board: undefined };
};

// A child keeps a card of its own only for a press a row cannot carry: a land the owner owes it (ownerLands), landed work
// the workspace no longer holds, words left in its composer. Whatever it asks of the reader rides up on its parent's card
// instead (callsOwner), and a draft has no record to ride with, unless it is a fresh session's. In the archive none does:
// every press there is withheld until a card is restored. `card` is the one it would ride, which is in the fleet.
export const standsAlone = (agent: PlacedAgent, card: PlacedAgent): boolean =>
    agent.archivedAt === undefined &&
    (((agent.status === "ready" || agent.status === "landing") && ownerLands(agent, card)) ||
        finishedNeedsReland(agent) ||
        heldByWords(agent) ||
        (agent.fresh === undefined && unregistered(agent.status)));

// What a riding conversation asks of its card: `over` is the one its stop is weighed against. A child answers to its
// supervisor first (supervisorIdOf), which may not be the parent whose card it rides; an automation's or an extension's
// earlier run answers to nobody but the reader, until a later run moved past it (runCallsOwner), measured from that run's
// movedAt. Attention when it calls the reader; Active while it is in flight, or stopped under a parent still supervising
// it; nothing more than the ledger once it has settled, or once its parent has moved past its stop (heardByParent), which
// leaves the card where its own standing puts it. Nor does a draft not sent yet (a fresh session being written) ask
// anything: the card it was opened from stays where it stood rather than jumping lanes under the reader's press. In the
// archive nothing is asking.
const asksOf = (rider: PlacedAgent, above: PlacedAgent, over: PlacedAgent): FleetLane => {
    if (rider.archivedAt !== undefined) {
        return "finished";
    }
    const agent = underParent(rider, above);
    const lane = laneOf(agent);
    const run = parentOf(agent.startedBy) === undefined;
    const overAt = run ? movedAt(above) : over.updatedAt;
    const calls = run
        ? runCallsOwner(agent, { run: lane, headAt: laterRunAnswers(agent) ? overAt : undefined })
        : callsOwner(agent, { child: lane, parent: laneOf(over), parentAt: overAt });
    if (calls) {
        return "attention";
    }
    return lane === "finished" || agent.status === "draft" || heardByParent(agent, overAt) ? "finished" : "active";
};

/**
 * Where each of these cards belongs, by its id: the lane its own standing files it in and why, and whose card it rides
 * under with what it asks of it. A card carrying the daemon's word (AgentSummary.board) keeps it for as long as the conversations it
 * was weighed against are here with theirs; anything else is read by the rules, over the cards given. So one function
 * serves the daemon placing its whole roster, the daemon placing again only what one moved card touched, a board narrowed
 * to part of the roster, a card this browser pressed a moment ago, and a sandbox older than the field.
 */
export const placesOf = (agents: readonly PlacedAgent[]): ReadonlyMap<string, BoardPlace> => {
    const byId = new Map(agents.map((agent) => [agent.id, agent] as const));
    const listed = (id: string | undefined): PlacedAgent | undefined => (id === undefined ? undefined : byId.get(id));
    // A conversation another one started rides its parent, never a stack, whether or not that parent is in this fleet.
    const runOf = (agent: PlacedAgent): string | undefined => (parentOf(agent.startedBy) === undefined ? runStackOf(agent) : undefined);
    let heads: ReadonlyMap<string, PlacedAgent> | undefined;
    // The card above by the records: its parent's, or for an automation's or an extension's earlier run its latest run's.
    const recorded = (agent: PlacedAgent): PlacedAgent | undefined => {
        const stack = runOf(agent);
        if (stack === undefined) {
            return listed(parentOf(agent.startedBy));
        }
        heads ??= stackHeads(agents, runOf);
        const head = heads.get(stack);
        return head === agent ? undefined : head;
    };
    // The one it rides under: that card, unless it keeps its own.
    const above = (agent: PlacedAgent): PlacedAgent | undefined => {
        const card = recorded(agent);
        return card === undefined || standsAlone(agent, card) ? undefined : card;
    };
    // Records naming each other's descendants as their parents have no top, so the lowest id among them stands as the card.
    const topOfRing = (agent: PlacedAgent, from: PlacedAgent): boolean => {
        const seen = new Set<string>();
        let lowest = agent.id;
        let at: PlacedAgent | undefined = from;
        while (at !== undefined && at !== agent && !seen.has(at.id)) {
            seen.add(at.id);
            lowest = at.id < lowest ? at.id : lowest;
            at = above(at);
        }
        return at === agent && lowest === agent.id;
    };
    const ridesByRule = (agent: PlacedAgent): BoardRide | undefined => {
        const card = above(agent);
        return card === undefined || topOfRing(agent, card)
            ? undefined
            : { under: card.id, asks: asksOf(agent, card, listed(supervisorIdOf(agent)) ?? card) };
    };
    // The stacks with a run the daemon has not said, which may be the latest now.
    const moved = new Set(agents.filter((agent) => agent.board === undefined).map(runOf));
    moved.delete(undefined);
    // The daemon's word, unless this board lacks the card it names or one it was weighed against has changed since.
    const said = (agent: PlacedAgent): BoardPlace | undefined => {
        const place = agent.board;
        if (place === undefined || (moved.size > 0 && moved.has(runOf(agent)))) {
            return undefined;
        }
        if (place.rides === undefined) {
            return place;
        }
        const card = listed(place.rides.under);
        const over = listed(supervisorIdOf(agent)) ?? card;
        return heldByWords(agent) || card?.board === undefined || over?.board === undefined ? undefined : place;
    };
    return new Map(
        agents.map((agent) => {
            const place = said(agent);
            if (place !== undefined) {
                return [agent.id, place];
            }
            const rides = ridesByRule(agent);
            const own = { lane: laneOf(agent), why: whyOf(agent) };
            return [agent.id, rides === undefined ? own : { ...own, rides }];
        }),
    );
};

/**
 * What joins a card to the ones its place is read off, besides its own id: its parent's id, its supervisor's, and the
 * stack its run is in, for a run nobody started. A place follows from the cards these names join, however far that goes,
 * and from no others: placed on their own they are placed as they are among the whole roster. So a roster too long to
 * place whole at every change (the daemon's archive) is placed one family at a time.
 */
export const kinOf = (agent: PlacedAgent): readonly string[] => {
    const parent = parentOf(agent.startedBy);
    const supervisor = supervisorIdOf(agent);
    const stack = parent === undefined ? runStackOf(agent) : undefined;
    return [
        ...(parent === undefined ? [] : [parent]),
        ...(supervisor === undefined || supervisor === parent ? [] : [supervisor]),
        // No conversation's id holds the character this starts with.
        ...(stack === undefined ? [] : [`\u0000stack\u0000${stack}`]),
    ];
};

// The conversations one rides under, nearest first. Stops at an id already met: a press on one of a ring of records can
// leave the others' said places closing it.
const ridesUp = (places: ReadonlyMap<string, BoardPlace>, id: string): readonly string[] => {
    const above = new Set([id]);
    for (let under = places.get(id)?.rides?.under; under !== undefined && !above.has(under); under = places.get(under)?.rides?.under) {
        above.add(under);
    }
    return [...above].slice(1);
};

/** The card a conversation is drawn on: its own, or the one at the top of what it rides under. */
export const cardIn = (places: ReadonlyMap<string, BoardPlace>, id: string): string => ridesUp(places, id).at(-1) ?? id;

/**
 * The conversations calling somebody from under `id`, however deep: the very ones that put its card in Attention. Its chat
 * lists them from here and by no rule of its own: with one, a card said "Needs you" over a chat that had nothing
 * to answer, since the chat's rule had no word for a need its subagent had raised (2026-12-28).
 */
export const callersUnder = (places: ReadonlyMap<string, BoardPlace>, id: string): readonly string[] =>
    [...places].flatMap(([rider, { rides }]) => (rides?.asks === "attention" && ridesUp(places, rider).includes(id) ? [rider] : []));

/**
 * The place of a card shown with less on it than it has (a conversation kept private from this reader): the lane and the
 * reason what is shown gives it, asking its family's card for no more than that.
 */
export const placeShown = (shown: AgentStanding, { rides }: BoardPlace): BoardPlace => {
    const own = { lane: laneOf(shown), why: whyOf(shown) };
    return rides === undefined ? own : { ...own, rides: { under: rides.under, asks: moreUrgent(own.lane, rides.asks) === own.lane ? rides.asks : own.lane } };
};

// Every agent calling somebody, each with the card it is drawn on: its own, or its family's where it rides one. A count
// is the cards, so a family counts once however many of its children call; the browser tab's chime wants the callers, since
// a second child calling under a family already in Attention is news although the lane's count does not move.
type Call = { readonly id: string; readonly card: string };
const callsIn = (places: ReadonlyMap<string, BoardPlace>): readonly Call[] =>
    [...places].flatMap(([id, place]) => ((place.rides?.asks ?? place.lane) === "attention" ? [{ id, card: cardIn(places, id) }] : []));
export const attentionCalls = (agents: readonly PlacedAgent[]): readonly Call[] => callsIn(placesOf(agents));

// WHICH OF THOSE CALLS ARE THIS READER'S: the daemon's word on a card is one for every reader, and who it waits on is this
// function of the two (agent-people.ts heardBy), by the rule the daemon's pushes follow, so the tab's chime, its mark and
// the Agents badge never call somebody about a conversation their phone would rightly stay quiet about. The board still
// shows everything.
export type HeardAgent = PlacedAgent & AudienceFacts;

// Whether what a conversation asks waits on the reader, judged by the card it rides (its family's top, or its automation's
// latest run), as the daemon judges a card down a family by the people of the conversation at its top.
const askedIn = (places: ReadonlyMap<string, BoardPlace>, agents: readonly HeardAgent[], reader: Reader): ((id: string) => boolean) => {
    const byId = new Map(agents.map((agent) => [agent.id, agent] as const));
    return (id) => {
        const card = byId.get(cardIn(places, id));
        return card === undefined || heardBy(card, reader, "asks");
    };
};

/** Whether what the conversation `id` asks is this reader's to answer. One the fleet does not hold is anybody's. */
export const asksReader = (agents: readonly HeardAgent[], reader: Reader): ((id: string) => boolean) => askedIn(placesOf(agents), agents, reader);

/** The calls among the fleet's that wait on the reader. */
export const callsFor = (agents: readonly HeardAgent[], reader: Reader): readonly Call[] => {
    const places = placesOf(agents);
    const theirs = askedIn(places, agents, reader);
    return callsIn(places).filter((call) => theirs(call.id));
};

/**
 * HOW MANY THINGS WAIT ON THE READER, the one count every badge draws: the Agents tile, the tab, the desktop app's bar, and
 * a sandbox's icon on Home and on a phone. The Attention lane's cards that are theirs, a family once, and for whoever runs
 * the sandbox the held automation wakes, which lead that lane with no card of their own.
 */
export const needsReader = (agents: readonly HeardAgent[], held: readonly Pick<AutomationApproval, "id">[], reader: Reader): number =>
    new Set(callsFor(agents, reader).map((call) => call.card)).size + (reader.email === undefined || reader.operates ? held.length : 0);

/** The owner's own tools, signed in as nobody: everything on the board is theirs to hear. */
export const EVERYONES: Reader = { email: undefined, operates: true };

// What one fleet owes a reader and how much of it is under way, as the desktop app's status bar and the sandbox switcher
// count it: what waits on them (needsReader), and the turns producing something right now (turnWorking).
export interface FleetAttention {
    readonly needsYou: number;
    readonly working: number;
}

export const fleetAttention = (agents: readonly HeardAgent[], held: readonly Pick<AutomationApproval, "id">[], reader: Reader = EVERYONES): FleetAttention => ({
    needsYou: needsReader(agents, held, reader),
    working: agents.filter(turnWorking).length,
});
