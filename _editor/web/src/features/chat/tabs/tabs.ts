import type { AgentOrigin } from "@intentic/sandbox-contract/schemas/agent";
import { endingHeard } from "@intentic/sandbox-contract/models/board/endings";
import { callsFor } from "@intentic/sandbox-contract/models/board/places";
import type { Reader } from "@intentic/sandbox-contract/schemas/agent-people";
import { t } from "@intentic/ui/i18n";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { computed, type ComputedRef } from "vue";
import { useAgents } from "../../../models/fleet/useAgents";
import { attentionLaneOrder, type FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { type FleetLane, laneOf, NO_ATTENTION } from "../../../models/agent-status/agentStatus-lanes";
import { rosterHeard } from "../../../models/fleet/useAgents-registry";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { draftPreview } from "../../../models/conversations/drafts/draftPreview";
import { useChat } from "../../../models/conversations/run/useChat";
import { standingOf, untouchedDraft } from "../../../models/conversations/tabs/tabFacts";
import { twinsOf } from "./titleTwins";

// Facts the open-chat list and header both need, kept as projections rather than component state, so the two
// surfaces (and the close-set menus) read the same thing instead of duplicating it.

// What a tab calls a conversation: derived title, else the draft preview, else "New agent"/"New chat". A
// stand-in title, replaced (not merged) the moment a real one arrives.
export const tabLabel = (conversation: Conversation): string =>
    conversation.title.value ??
    draftPreview(conversation.draft.value) ??
    (conversation.isolated.value ? useVocabulary().value.newAgent : t(`chat.words.newChat`));

// Titles two or more open chats share (titleTwins.ts), held once for every row that asks; made on first use, since this
// module is imported before the chat list exists.
let twins: ComputedRef<ReadonlySet<string>> | undefined;
export const twinTitles = (): ReadonlySet<string> =>
    (twins ??= computed(() => twinsOf(useChat().conversations.value.map((conversation) => conversation.title.value)))).value;

// Opened by an outside message (a Discord mention, a visitor, a webhook) rather than the user; read from the
// fleet registry, since a plain conversation carries no origin of its own.
export const originOf = (conversation: Conversation): AgentOrigin | undefined => useAgents().agentById(conversation.conversationId)?.origin;

// Off the board though still open: reopened from the archive, or its agent has since been swept there.
// Distinguishes it from a live agent's chat.
export const isArchived = (conversation: Conversation): boolean => useAgents().agentById(conversation.conversationId)?.archivedAt !== undefined;

// Gone from the board: the roster once filed this chat (`registered` latches from it), this window has heard the roster
// since, and it lists the chat no more, which leaves only the archive or deletion. The roster is every live agent of
// this box (agents-registry list), so absence is an answer; another box's chat is filed by a roster that never reaches here.
const leftRoster = (conversation: Conversation): boolean =>
    conversation.registered.value && conversation.box.value === undefined && rosterHeard.value;

// Same lane as the board's card, from the same rule (laneOf), over the best card available here, in the order of
// what each can know:
// - the fleet's own entry, whenever this window's roster holds one, or the archive's: a filed chat owes nothing, since
//   the archive surfaces none of its asks (boardAnswer, childLook), so it never claims Attention
// - what this window can see for itself: a turn running or refused right here outranks any older account
// - a chat that has left the roster settled in Finished, wherever it went: the standing below is older than that news
// - the standing the card carried in when it opened the chat (Conversation.standing), for a roster that hasn't
//   answered in this window — the one thing that keeps a popped-out chat from re-deciding the lane alone
// - failing all of these, the client standing the board's own draft card would carry (tabFacts.standingOf)
// A second rule here is how one conversation sat in Attention on the board and Finished in the switcher, and how an
// archived chat sat in a popped-out window's Attention long after the board had filed it.
export const laneOfTab = (conversation: Conversation, agent: FleetAgent | undefined): FleetLane => {
    if (agent !== undefined) {
        const lane = laneOf(agent);
        return lane === `attention` && agent.archivedAt !== undefined ? `finished` : lane;
    }
    const here = standingOf(conversation);
    if (here === `starting` || here === `failed`) {
        return laneOf({ status: here, attention: NO_ATTENTION });
    }
    if (leftRoster(conversation)) {
        return `finished`;
    }
    return laneOf(conversation.standing.value ?? { status: here, attention: NO_ATTENTION });
};

const idsOf = (list: readonly Conversation[]): ReadonlySet<string> => new Set(list.map((conversation) => conversation.conversationId));

export const othersOf = (id: string): ReadonlySet<string> => idsOf(useChat().conversations.value.filter((conversation) => conversation.conversationId !== id));

export const toRightOf = (id: string): ReadonlySet<string> => {
    const list = useChat().conversations.value;
    const index = list.findIndex((conversation) => conversation.conversationId === id);
    return idsOf(index === -1 ? [] : list.slice(index + 1));
};

export const allTabs = (): ReadonlySet<string> => idsOf(useChat().conversations.value);

// Every chat in one lane, for either surface: the sweep Close Others/Close to the Right can't express. An
// untouched draft is left out (it goes on its own the moment focus leaves), and so is the focused chat: clearing a lane
// tidies around what is being read rather than closing it out from under the reader.
export const tabsInLane = (lane: FleetLane): ReadonlySet<string> => {
    const { agentById } = useAgents();
    const focused = useChat().activeId.value;
    return idsOf(
        useChat().conversations.value.filter(
            (conversation) =>
                conversation.conversationId !== focused &&
                !untouchedDraft(conversation) &&
                laneOfTab(conversation, agentById(conversation.conversationId)) === lane,
        ),
    );
};

// The chats waiting on the reader, in the order Next Chat That Needs You walks them, this sandbox's own: what the Agents
// badge counts first (callsFor), in Attention's order, then finished turns the chime would tell them of (endingHeard) and
// they have not read, oldest first, so a run of presses reads them in the order they came. Never a subagent that reported
// to its parent, or an automation's or an extension's run: read off each card's own lane and mark, the walk was 44 chats
// long on a board where none of them was the reader's (2026-12-26).
export const needsYouQueue = (fleet: readonly FleetAgent[], reader: Reader): FleetAgent[] => {
    const own = fleet.filter((agent) => agent.sandboxId === undefined);
    const ids = new Set(own.map((agent) => agent.id));
    const calling = new Set(callsFor(own, reader).map((call) => call.id));
    const waiting = own.filter((agent) => calling.has(agent.id)).toSorted(attentionLaneOrder);
    const unread = own
        .filter((agent) => agent.unread && laneOf(agent) === `finished` && !calling.has(agent.id) && endingHeard(agent, reader, (id) => ids.has(id)))
        .toSorted((a, b) => a.updatedAt - b.updatedAt);
    return [...waiting, ...unread];
};
