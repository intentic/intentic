import { chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import type { AgentStatus } from "@intentic/sandbox-contract/schemas/agents";
import { type ChatState, offerOf } from "@intentic/sandbox-contract/schemas/chat-state";
import type { AgentStanding, ClientAgentStatus } from "./agentStatus-standing";

/* WHAT A CHAT SHOWS AND WHICH OF ITS PRESSES WORK, off its card. The sandbox states it whole (AgentSummary.chat), by one
   rule every program that states cards shares (the contract's models/board/chat-situation.ts), so nothing here works out from a
   status, a failure code or a frame what a press would do. A card this browser draws ahead of the sandbox (a press just
   made, useAgents-provisional.ts) says it by the same rule, over what that press is known to start or end. */

/** A card as far as its chat is read off it. */
export type ChatCard = AgentStanding & { readonly run?: string | undefined };

const unfiled = (status: ClientAgentStatus): ChatState => ({ situation: status === `starting` ? `working` : `idle`, offers: [] });

// The older statement of the same press (AgentSummary.press), which names no press and says nothing of a turn coming back.
const fromPress = (card: ChatCard, status: AgentStatus): ChatState => {
    const ending = card.press?.kind === `continue` ? card.press.ending : undefined;
    // A land runs beside how the turn ended: its press says which of the two resting standings is under it.
    const under = status === `landing` ? (ending === undefined ? `idle` : `stopped`) : status;
    return chatStateOf({ status: under, next: card.next, ending, run: card.run, continues: ending === undefined ? undefined : { id: `` } });
};

/** What this card's chat shows and offers now. */
export const chatOf = (card: ChatCard): ChatState => {
    const { status } = card;
    if (status === `draft` || status === `starting` || status === `failed` || status === `resumed`) {
        return unfiled(status);
    }
    // compat(daemon<1.471.0): a sandbox that does not state its chats is read by its press, by the same rule
    return card.chat ?? fromPress(card, status);
};

/** The Continue the sandbox named, for the press to name back; undefined from a sandbox that names none. */
export const continueNamed = (card: ChatCard | undefined): string | undefined => offerOf(card?.chat, `continue`)?.id;
