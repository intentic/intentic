import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { fleetAttention, placesOf } from "@intentic/sandbox-contract/models/board/places";
import { DEMO_USER } from "../../world/account";
import type { PresenceUser, SystemEvent } from "@intentic/sandbox-contract/events/system-events";
import { refuse } from "@intentic/contract-serve";
import { automationApprovals } from "../../fixture/automations";
import { DESK_AWAITING_ID, DESK_FEATURED_ID, deskRoster } from "../../fixture/desk";
import { AWAITING_AGENT_ID, busyFinished, busyFleet, FEATURED_AGENT_ID, fleetRoster, quietCard } from "../../fixture/fleet";
import { vastFleet } from "../../fixture/vast";
import { demoNeeds } from "../../fixture/needs";
import { accessWallCard, repeatedFailureCard, runnerUnfitCard, specimenCard, workspaceBrokenCard } from "../../fixture/specimen";
import { contactTaskCard } from "../../fixture/specimens/contactTask";
import { withTitleReading } from "../../fixture/titleReadings";
import { handedOnCards } from "../../fixture/home/handedOn";
import { homeAgent } from "../../fixture/home/recording";
import type { HomeSandbox } from "../../fixture/home/sandboxes";
import { homeCardOf } from "./homeCards";
import { framedForCaller } from "../seal/sealWorld";
import { withChat } from "../../fixture/chats/chatFacts";
import { demoMode, demoQuiet, deskEdition, freshEdition, homeRecording, photographed } from "../../mode";
import { demoState } from "../../states";

// The live agent board the demo mutates and re-broadcasts: the roster, who it waits on, and the pub/sub every
// write goes through (snapshot-not-diff, newest rev wins).

export const STARTED_AT = Date.now();

// Which recording's two special cards this page serves: the run with a script behind it, and the one parked on a question.
export const FEATURED_ID = deskEdition ? DESK_FEATURED_ID : FEATURED_AGENT_ID;
export const AWAITING_ID = deskEdition ? DESK_AWAITING_ID : AWAITING_AGENT_ID;

const servedRoster = (): AgentSummary[] => {
    // The home conversation is a card like any other; the home mode serves it alone, the hero mode beside the showcase.
    const home = homeRecording ? [homeAgent(DEMO_USER.email, STARTED_AT)] : [];
    if (demoMode.id === `home`) {
        return home;
    }
    const more =
        demoMode.id === `busy` ? [...busyFleet(STARTED_AT), ...busyFinished(STARTED_AT)] : demoMode.id === `vast` ? vastFleet(STARTED_AT) : [];
    const fleet = [...fleetRoster(STARTED_AT), ...more];
    const agents = deskEdition ? deskRoster(STARTED_AT) : fleet.filter((agent) => demoMode.agents?.includes(agent.id) ?? true);
    // The transcript specimen, the conversation no account can serve, the two a press would only send into the same wall
    // (fixture/specimen.ts) and the one another sandbox drives (fixture/specimens/contactTask.ts) ride along in a dev build only, and never into a screenshot, a sandbox's first day or the
    // landing page's hero: a shot taken off a dev server must match one taken off the build, and the site's dev server is
    // where the hero is judged, where four failed and asking cards read as a broken product.
    const specimens = [
        specimenCard(STARTED_AT),
        accessWallCard(STARTED_AT),
        workspaceBrokenCard(STARTED_AT),
        repeatedFailureCard(STARTED_AT),
        runnerUnfitCard(STARTED_AT),
        contactTaskCard(STARTED_AT),
    ];
    const served = import.meta.env.DEV && !photographed && !freshEdition && demoMode.id !== `hero` ? [...agents, ...specimens] : agents;
    return [...home, ...(demoQuiet() ? served.map(quietCard) : served)];
};
export const roster = { agents: servedRoster(), rev: 1 };

// What each card still waits on people for, read from the needs fixture every time the roster goes out, as the daemon's
// registry reads its needs store: answering one in the inbox takes the chip off the board on the next frame.
const withNeeds = (agent: AgentSummary): AgentSummary => {
    const open = demoNeeds().filter((need) => need.conversationId === agent.id && (need.status === `open` || need.status === `working`));
    return open.length === 0
        ? agent
        : {
              ...agent,
              attention: { ...agent.attention, need: true },
              needs: open.map((need) => ({ id: need.id, kind: need.subject.kind, title: need.title, status: need.status })),
          };
};
// Everything that waits on the reader answered (states.ts `attention`): the board most days, a full Active beside it.
const attentionClear = demoState(`attention`) === `clear`;
// `sandbox` is the one asking (fixture/home/sandboxes.ts): its own home turn shows on its home card (homeCards.ts).
// Then what its chat shows (chatFacts.ts), framed for the demo's one person (seal/sealWorld.ts): a conversation sealed from her goes out as its sealed card. Then
// each card's place on the board, as the daemon says it with the card.
export const boardAgents = (sandbox: HomeSandbox = `shop`): AgentSummary[] => {
    // What the personal assistant handed to this sandbox, in the home recording (fixture/home/handedOn.ts).
    const handed = homeRecording ? handedOnCards(sandbox, STARTED_AT) : [];
    const cards = [...roster.agents, ...handed].map((agent) => framedForCaller(withTitleReading(withChat(withNeeds(homeCardOf(agent, sandbox))))));
    const places = placesOf(cards);
    const placed = cards.map((card) => ({ ...card, board: places.get(card.id) }));
    return attentionClear ? placed.filter(({ board }) => (board?.rides?.asks ?? board?.lane) !== `attention`) : placed;
};

// Held automation approvals project onto the board's attention lane; a desk runs no automations.
export const heldApprovals = () => (deskEdition || freshEdition || attentionClear ? [] : automationApprovals(Date.now()));
export const listeners = new Set<(event: SystemEvent) => void>();

export const broadcastRoster = (): void => {
    roster.rev += 1;
    const frame: SystemEvent = { kind: `agents`, agents: boardAgents(), rev: roster.rev };
    for (const listener of listeners) {
        listener(frame);
    }
};

export const amendAgent = (id: string, amend: (agent: AgentSummary) => AgentSummary): AgentSummary | undefined => {
    const index = roster.agents.findIndex((agent) => agent.id === id);
    const found = roster.agents[index];
    if (found === undefined) {
        return undefined;
    }
    const next = amend(found);
    roster.agents = roster.agents.with(index, next);
    broadcastRoster();
    return next;
};

export const patchAgent = (id: string, patch: Partial<AgentSummary>): AgentSummary | undefined => amendAgent(id, (found) => ({ ...found, ...patch }));

// The answer every card route gives: the card as it now stands, or the daemon's refusal for an id it does not hold.
export const agentAnswer = (agent: AgentSummary | undefined): AgentSummary => withChat(agent ?? refuse(`No such agent.`, 404));

// The two demo presence users; TEAMMATE alone tells the whole sharing story.
export const OWNER: PresenceUser = {
    clientId: `demo-owner`,
    email: `ada@acme.dev`,
    name: `Ada Lovelace`,
    tier: `owner`,
    idle: false,
    view: `workspace`,
};
export const TEAMMATE: PresenceUser = {
    clientId: `demo-mate`,
    email: `grace@acme.dev`,
    name: `Grace Hopper`,
    tier: `collaborator`,
    idle: true,
    view: `agents`,
};

// The master view's two reads (features/home/): the demo person's home conversation,
// and their own share of the board's Attention lane. Most fixture cards name no owner because the demo person started
// them, so those count as theirs; a card another member answers for does not.
export const homeDoors = {
    home: () => ({
        conversationId: homeConversationId(DEMO_USER.email),
        agent: homeRecording ? roster.agents.find((agent) => agent.id === homeConversationId(DEMO_USER.email)) : undefined,
        lands: `itself` as const,
    }),
    attentionMine: () =>
        fleetAttention(
            boardAgents().filter((agent) => agent.owner === undefined || agent.owner.email === DEMO_USER.email),
            [],
        ),
};
