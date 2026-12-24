import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { t } from "@intentic/ui/i18n";
import { attentionReason } from "../agent-status/agentStatus-attention";
import { movingTitle } from "../agent-status/agentStatus-clock";
import { laneOf } from "../agent-status/agentStatus-lanes";
import { type AgentStanding, turnInFlight, watching } from "../agent-status/agentStatus-standing";
import { accountName } from "../providers/accountName";

// The card without what its last turn left for a person: a follow-up it named (`leftOpen`), something it asked for
// (`need`), or a child's stop the daemon lifted it for (`board`). They keep it in Attention, but its own turn ended and
// its work is all in, so they say nothing about the files it landed.
const withoutFollowUps = (agent: AgentStanding): AgentStanding => ({
    ...agent,
    board: undefined,
    attention: { ...agent.attention, leftOpen: false, need: false },
});

// One bit, "more of this session's work is to come", for surfaces that name an agent by its output rather than itself
// (the Changes panel's From legend). Read off the board's own lane, except that a card in Attention only for a follow-up
// counts as done here (2026-12-22): the dot used to call landed work unfinished for a "left open" line in the chat. A
// static dot, not the running spinner or a per-status icon: this is a filter control, and a chip per landed session would
// make the legend the busiest thing on the panel. `undefined` agent means it left the roster (archived or retired), which
// counts as finished. `provider` is whose account a booked move goes to.
export const unfinishedMark = (card: (AgentStanding & { readonly provider?: AgentProvider }) | undefined): { dot: string; label: string } | undefined => {
    if (card === undefined) {
        return undefined;
    }
    const agent = laneOf(card) === `attention` ? withoutFollowUps(card) : card;
    const lane = laneOf(agent);
    if (lane === `finished`) {
        return undefined;
    }
    return lane === `active`
        ? { dot: `bg-link ring-2 ring-link/30`, label: activeLabel(agent, card.provider) }
        : /* Named by the same reason the board's chip wears — including the bare `awaiting` this used to name
           * for itself. That fallback was the only place in the app that said something for a turn parked with
           * no flag raised, which is why it read as this mark's own quirk rather than as the hole it was; it
           * belongs to `attentionReason`, where every surface gets it. Kept here as a runtime floor for the
           * same reason STATUS_META keeps its `??`: a lane is decided by a status off an untyped wire, so a
           * build one version behind can be handed a standing it has no word for, and a chip reading
           * `undefined` in a legend is worse than one reading the plainest true thing. */
          { dot: `bg-primary-500`, label: attentionReason(agent) ?? t(`agents.agentStatus.waitingOn`) };
};

// "Working" would be wrong for the three Active cards that aren't: one is waiting on the world, one on a spent
// allowance's reset, one is being carried to another account. All restart themselves, so the label says which kind of
// unfinished rather than claiming work.
const activeLabel = (agent: AgentStanding, provider: AgentProvider | undefined): string => {
    const next = agent.next;
    // A booked move names its destination.
    if (next?.kind === `rerun`) {
        return next.onto === undefined ? t(`agents.agentCard.resendBooked`) : movingTitle(provider === undefined ? undefined : accountName(provider, next.onto));
    }
    if (turnInFlight(agent)) {
        return t(`agents.agentStatus.stillWorking`);
    }
    if (watching(agent)) {
        return t(`agents.agentStatus.waitingOnCondition`);
    }
    // Nothing running and something set to go: scheduled, the word its corner wears, never "still working".
    return next === undefined ? t(`agents.agentStatus.stillWorking`) : t(`chat.chatHeld.scheduled`);
};
