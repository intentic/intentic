import type { AgentChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { navigation } from "../../../workbench/navigation/navigation";
import { agentChangesKey, agentDiffs } from "../../../features/agents/review/useAgentChanges";
import { unregistered } from "../../../models/agent-status/agentStatus-standing";
import { useAgents } from "../../../models/fleet/useAgents";
import { type FleetAgent, windowFinished } from "../../../models/fleet/useAgents-fleet";
import { useChat } from "../../../models/conversations/run/useChat";
import { queryClient } from "../../../lib/queryPersistence";
import { isPage } from "../../../lib/routes/links";
import type { WarmTask } from "../warmPlan";
import { cardWishes } from "./cardWishes";
import { diffWishes } from "./diffWishes";
import { reviewsToRead, type ReviewToRead } from "./reviewsToRead";

// Warms each board card's transcript before the click, for the cards visible on /agents (windowFinished's window) in
// board order: attention, active, then finished. The focused card's changes too, after its transcript (cardWishes.ts).
// Skips cards with no registry entry (unregistered), since the daemon does not know their ids.

// Caps board cards warmed; one read each and up to three for the focused one, kept well under the plan's cap so it can't crowd out review diffs.
const MAX_CARDS = 40;

const { lanes } = useAgents();
const { active } = useChat();

// Rows for a review whose list is already in hand, warmed the beat after it lands. A card with no
// changes contributes nothing. Which reviews to warm is reviewsToRead's job.
const reviewRowWishes = ({ agentId, band, rows }: ReviewToRead): readonly WarmTask[] => {
    const held = queryClient.getQueryData<AgentChanges>(agentChangesKey(agentId));
    const listed = (held?.repos ?? [])
        .flatMap((group) => group.changes.map((change) => ({ repo: group.repo, path: change.path, revision: change.revision })))
        .slice(0, rows);
    return diffWishes(`agent:diff`, band, listed, agentDiffs(agentId));
};

// The open agent's id, if the current route is one.
const openAgentId = (): string | undefined => {
    const route = navigation().currentRoute.value;
    return isPage(route, `agent`) ? String(route.params[`id`] ?? ``) : undefined;
};

// Agents whose completed turn is `landed`: the diff now lives as workspace changes, which is what gets
// read ahead. `ready` (held on the branch, auto-land off) is excluded; that review is the only place it can be read.
const landedAgents = (board: readonly (readonly FleetAgent[])[]): ReadonlySet<string> =>
    new Set(
        board
            .flat()
            .filter((agent) => agent.status === `landed`)
            .map((agent) => agent.id),
    );

export const agentsWarmSource = (): readonly WarmTask[] => {
    const board = lanes.value;
    // The focused card gets `now`: it's on screen, and finished-window pinning must agree with the lane.
    const focused = active.value.conversationId;
    const finished = windowFinished(board.finished, focused, (agent) => agent.id).shown;
    const cards = [...board.attention, ...board.active, ...finished]
        .filter((agent) => !unregistered(agent.status))
        .slice(0, MAX_CARDS)
        .flatMap((agent) => cardWishes(agent, agent.id === focused));
    // Review rows come first: within a band, source order decides, and an open review outranks the card list.
    const reviews = reviewsToRead(
        openAgentId(),
        focused,
        board.attention.filter((agent) => !unregistered(agent.status)).map((agent) => agent.id),
        landedAgents([board.attention, board.active, board.finished]),
    ).flatMap(reviewRowWishes);
    return [...reviews, ...cards];
};
