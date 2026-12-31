import type { Tip } from "@intentic/ui";
import { leftOpenCouldDo } from "@intentic/sandbox-contract/schemas/agents";
import { computed } from "vue";
import { useAuth } from "../../../../client/auth/useAuth";
import { attentionReason } from "../../../../models/agent-status/agentStatus-attention";
import { cardLine, type FamilyChip, type StandingChip, standingChip } from "../../../../models/agent-status/agentStatus-chips";
import { activityLine, agentDisplayTitle, agentStandingMeta, agentStatusMeta } from "../../../../models/agent-status/agentStatus-meta";
import { conflictIsYours, turnWorking } from "../../../../models/agent-status/agentStatus-standing";
import { useStackTitle } from "../../../../models/agent-status/extensionRuns";
import { parentOf } from "../../../../models/agent-status/ownership";
import { titleWords } from "../../../../models/agent-status/titleWords";
import { previewOf } from "../../../../models/conversations/panel/useChat-strip";
import { settingsPagesOf } from "../../../../models/conversations/review/conflictResolution";
import { settingsChip, useOwnerHold, useWorkspaceRefusal } from "../../../../models/conversations/review/settingsRefusal";
import { reachLine } from "../../../../models/fleet/board/reachLine";
import { useCardStamps } from "../../../../models/fleet/board/useCardStamps";
import { useAgents } from "../../../../models/fleet/useAgents";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { providerAccounts } from "../../../../models/providers/providerAccounts";
import { useChildCount } from "../../../../parts/fleet/childCount";
import { landedAway } from "../../fleet/agentStatus-land";
import { useCardClock } from "./cardClock";
import { cardServingAccount } from "./cardServingAccount";

// WHAT A CARD SAYS OF ITS AGENT, READ ONCE FOR THE TWO THAT SAY IT: the card itself (AgentCard), in marks and short words,
// and the board's peek (CardPeek), in whole ones. A reading of either's own would be a card and a panel telling
// two stories about one agent.

export type CardChip = StandingChip & { readonly hint?: Tip; readonly family?: true };

// What another agent's card is called, for the corner of a card whose messages wait on that agent's land.
const titleOfAgent = (conversationId: string): string | undefined => {
    const awaited = useAgents().agentById(conversationId);
    return awaited === undefined ? undefined : agentDisplayTitle(awaited);
};

export const useCardReading = (agentOf: () => FleetAgent, callOf: () => FamilyChip | undefined) => {
    const { user } = useAuth();
    // The conversation that spawned this one; a card only a child standing apart from its parent wears (ParentMark).
    const parent = computed(() => parentOf(agentOf().startedBy));
    // What the card says of the failure it ended on: one line at rest, the words whole in its peek (cardFailure). A land
    // that broke keeps the line after the next turn cleared the turn's failure, since its work is still stuck. A refusal for
    // access the conversation has since moved past says where it went instead, and asks nothing in the corner (cardLine).
    const failure = computed(() => {
        const agent = agentOf();
        return cardLine(agent, cardServingAccount(agent.provider, agent.account, providerAccounts.value[agent.provider] ?? []));
    });
    // A refusal the conversation has moved past rests as an idle card does: the red error glyph beside "Moved to …" said the
    // opposite of the line under it (cardLine).
    const meta = computed(() => (failure.value?.moved === true ? agentStatusMeta(`idle`) : agentStandingMeta(agentOf())));
    // The other half of a refused land, and the reason a card can offer no press on one that is plainly conflicted: no
    // rebase reaches a file the user has uncommitted edits on, so the card says so in the same seat instead of offering the
    // agent. Never both: `conflictIsYours` is exactly the case laneDrop withholds `resolve` for.
    // The daemon re-reads the refusal once they are committed, moving the card on by itself; a deletion it can also answer.
    const yoursToClear = computed(() => {
        const agent = agentOf();
        return agent.archivedAt === undefined && (agent.attention.conflict || agent.status === `conflict`) && conflictIsYours(agent);
    });
    // The Sandbox pages that wrote every file of such a refusal, when one did: then the sentence names them, as the review does.
    const workspaceRefusal = useWorkspaceRefusal(agentOf, () => yoursToClear.value);
    const settingsPages = computed(() => settingsPagesOf(workspaceRefusal.value));
    // What the owner's half is, off their own Changes: a deletion is named and answered as one (CardOwnerHold).
    const ownerHold = useOwnerHold(agentOf, () => yoursToClear.value, () => workspaceRefusal.value);
    // The corner's word and tint, from the projection the rails read too (agentStatus.standingChip): why it needs you,
    // else why the agents it started do (their mark rides along, so their ask never reads as this card's own), else that it
    // worked since you last looked, else that a review you opened on it did, else nothing and nothing: how it stands is the mark its line starts with (cardLead).
    const chip = computed<CardChip | undefined>(() => {
        const agent = agentOf();
        const call = callOf();
        const moved = failure.value?.moved === true;
        const family = call === undefined ? undefined : { ...call, family: true as const };
        const asked = family !== undefined && family.news !== true && (attentionReason(agent) === undefined || moved);
        const own = asked ? family : ((moved ? undefined : standingChip(agent, titleOfAgent)) ?? (family?.news === true ? family : undefined));
        // Files a Sandbox page wrote are not "Your edits": named as the review names them (settingsPages), as the rail's row
        // names them too (settingsChip).
        return settingsChip(own, agent, settingsPages.value, ownerHold.value?.kind === `deleted`);
    });
    const working = computed(() => turnWorking(agentOf()));
    // The "when" for both seats, corner and closing row: they read it, so a tick redraws them, never this card (cardClock.ts).
    const clock = useCardClock(agentOf, () => working.value, titleOfAgent);
    // The count beside its time or its model already says how many children work (ChildCount); this line describes the agent's own activity.
    const activityText = computed(() => activityLine({ activity: agentOf().activity }));
    // The family it started, for a tile card's disc and the peek.
    const family = useChildCount(agentOf);
    // Work this agent landed that's no longer in the tree; excluded in the archive, like every other press (restore first).
    // Takes the Ready button's slot: Land now would leave the discarded half missing (the hardest wrong to notice), so Land
    // again replaces it when both apply. Named by who took it out when the sandbox could tell, and offering no Land again
    // when that was an agent, whose doing it was on purpose (the card menu keeps it).
    const away = computed(() => (agentOf().archivedAt === undefined ? landedAway(agentOf(), user.value?.email) : undefined));
    // What vouches for its work, as stamps in its corner (useCardStamps.ts): its own last check, then each kind of check a
    // fresh session ran on it.
    const stamps = useCardStamps(agentOf);
    // Where its last turn put its work besides its branch (reachLine.ts): live files, a clone of its own, a push. Kept
    // while a new turn runs, unlike the stamps: the work it names stays where it went until a turn puts it back.
    const reach = computed(() => reachLine(agentOf().reach));
    // What its last turn's closing words left that nobody waits for. A running turn is past it: its own closing says it anew.
    const couldDo = computed(() => (working.value ? [] : leftOpenCouldDo(agentOf().leftOpen)));
    // AN AUTOMATION'S OR AN EXTENSION'S RUN GOES BY ITS STACK'S NAME (extensionRuns.stackTitleOf), whether or not earlier runs
    // ride it yet, so the card never changes its name as the second run arrives. Nothing on its face repeats that name: no
    // provenance line, no minted branch, and its line starts with what opened it rather than counting its own history (cardLead).
    const stack = useStackTitle(agentOf);
    // Let the pencil read its own words. Only an untitled card needs them when drawing the title.
    const unsentWords = (): string | undefined => previewOf(agentOf().id);
    const title = computed(() => stack.value ?? agentDisplayTitle(agentOf(), agentOf().title === undefined ? unsentWords() : undefined));
    const words = computed(() => titleWords(agentOf(), title.value, user.value?.email));
    return {
        parent, failure, meta, yoursToClear, workspaceRefusal, settingsPages, ownerHold, chip, working, clock, activityText,
        family, away, stamps, reach, couldDo, stack, unsentWords, title, words,
    };
};
