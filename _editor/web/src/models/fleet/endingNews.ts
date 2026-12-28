import { endingHeard } from "@intentic/sandbox-contract/models/board/endings";
import { cardIn, placesOf } from "@intentic/sandbox-contract/models/board/places";
import type { Reader } from "@intentic/sandbox-contract/schemas/agent-people";
import { laneOf } from "../agent-status/agentStatus-lanes";
import { answeredAt } from "../agent-status/answeredAt";
import type { FleetAgent } from "./useAgents-fleet";

/**
 * Whether this agent's last ending is news to the reader that they have not opened, which every sound, mark and list of
 * such endings asks here: what the sandbox says on its card (sandbox-contract schemas/agent-news.ts), less one opened in
 * this window a moment ago, which the next roster will say too. `hears`: whether a conversation is on this board.
 */
export const endingNews = (agent: FleetAgent, reader: Reader, hears: (id: string) => boolean): boolean => {
    if (!agent.unread || laneOf(agent) !== `finished`) {
        return false;
    }
    // compat(daemon<1.476.0): a sandbox older than the news on its cards leaves whose ending it is to this window
    return agent.hears === undefined ? endingHeard(agent, reader, hears) : agent.news?.kind === `finished`;
};

/**
 * Whether `child`'s ending came after the reader last opened `card`, the one it rides under. The card's corner says
 * endings on its children's behalf, and a word there goes when the card is opened, whosever it is: until 2026-12-28 a
 * review's "Updated" outlived every press on the card wearing it, until the review itself was opened. That one is still
 * unread, which its own row says (ChildRow).
 */
export const endedSinceOpened = (card: Pick<FleetAgent, "seenAt">, child: FleetAgent): boolean =>
    (child.news?.at ?? answeredAt(child)) > (card.seenAt ?? 0);

/** Whether `card`'s corner has such an ending to say, of anything in `fleet` riding under it. */
export const newsUnder = (card: FleetAgent, fleet: readonly FleetAgent[], reader: Reader): boolean => {
    const news = fleet.filter((agent) => agent !== card && endingNews(agent, reader, () => true) && endedSinceOpened(card, agent));
    if (news.length === 0) {
        return false;
    }
    const places = placesOf(fleet);
    return news.some((agent) => cardIn(places, agent.id) === card.id);
};
