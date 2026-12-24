import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { t } from "@intentic/ui/i18n";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { freshOffered } from "../../composer/fresh/composerFresh";

/**
 * The message that has the agent do what it left or offered. Where the chat has grown large the next turn starts fresh,
 * as the composer's own switch would have it: the items say what is left, so it needs little of what the last one read.
 */
export const doThese = (
    conversation: Pick<Conversation, "startFresh">,
    items: readonly LeftOpenItem[],
    card: FleetAgent | undefined,
    now: number,
): string => {
    if (freshOffered(card, now)) {
        conversation.startFresh.value = true;
    }
    return t(`chat.chatLeftOpen.doWith`, { items: items.map((item) => `- ${item.text}`).join(`\n`) });
};
