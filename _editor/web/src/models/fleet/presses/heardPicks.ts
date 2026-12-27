import { watch } from "vue";
import type { HeldPick, RecordedRun } from "../../conversations/session/selectionReducer";
import type { Conversation } from "../../conversations/session/conversation";
import { conversations } from "../../conversations/tabs/useChat-tabs";
import { registry } from "../useAgents-registry";

/* A PICK MADE ANYWHERE STANDS IN EVERY COMPOSER ON THE CHAT. The sandbox holds what a person picked for the next turn and
   says it on the card (AgentSummary.picked) until a turn begins on it, so a chat open on a phone follows a pick made on a
   laptop, and one opened later starts on it. Only a change on the card moves a composer: what the reader picks here is
   told to the sandbox (pickTeller.ts), and while that is on its way the card still says the pick before it.

   SO DOES THE ACCOUNT THE CARD SAYS THE CONVERSATION RUNS ON. The board draws the sandbox's record; a composer that heard
   of it only from a turn's session frame said another account for as long as the sandbox took to prepare the turn, or for
   good where the conversation was moved with no turn running (2026-12-27). */

const keyOf = (picked: HeldPick | undefined): string => (picked === undefined ? `` : JSON.stringify([picked.agent, picked.harness, picked.model, picked.effort, picked.account]));

// Said by this very composer, so writing it back would only replace what the reader asked for (an effort above the
// model's scale) with what it came to.
const standsOn = (conversation: Conversation, picked: HeldPick): boolean => {
    const { agent, harness, model, effort, account } = conversation.selection.followRouting.value;
    return keyOf({ ...picked, agent, harness, model, effort, account }) === keyOf(picked);
};

const heard = new WeakMap<Conversation, string>();

const followPick = (conversation: Conversation, picked: HeldPick | undefined): void => {
    const key = keyOf(picked);
    const before = heard.get(conversation) ?? ``;
    if (key === before) {
        return;
    }
    heard.set(conversation, key);
    if (picked === undefined || !standsOn(conversation, picked)) {
        conversation.selection.apply({ kind: `pickHeard`, picked });
    }
};

const ran = new WeakMap<Conversation, string>();

const followRecord = (conversation: Conversation, on: RecordedRun): void => {
    const key = JSON.stringify([on.provider, on.account]);
    if (ran.get(conversation) === key) {
        return;
    }
    ran.set(conversation, key);
    conversation.selection.apply({ kind: `recordHeard`, on });
};

/** Keeps every chat this window holds on what its card says: the pick waiting for the next turn, and the account it runs on. */
export const followHeardPicks = (): void => {
    watch(
        () => {
            const cards = new Map(registry.value.map((agent) => [agent.id, agent] as const));
            return conversations.value.flatMap((conversation) => {
                const saying = conversation.selection.teller.telling.value || conversation.turn.moves.moving.value;
                const card = conversation.placement.value === undefined && !saying ? cards.get(conversation.conversationId) : undefined;
                return card === undefined ? [] : [{ conversation, picked: card.picked, on: { provider: card.provider, account: card.account } }];
            });
        },
        (open) => {
            for (const { conversation, picked, on } of open) {
                followPick(conversation, picked);
                followRecord(conversation, on);
            }
        },
        { immediate: true },
    );
};
