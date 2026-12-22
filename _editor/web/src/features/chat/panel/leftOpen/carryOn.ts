import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { t } from "@intentic/ui/i18n";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { freshOffered } from "../../composer/fresh/composerFresh";

/**
 * What the last turn left, put in the composer rather than sent: the reader's own words go with it, and the send keeps
 * every rule a send has. Where the chat has grown large it turns on the composer's Start fresh too, one press from off
 * again: the items say what is left, so the next turn needs little of what the last one read. Not for a decision alone,
 * which is made on what was just said.
 */
export const carryInto = (
    conversation: Pick<Conversation, "draft" | "startFresh" | "pickUp">,
    items: readonly LeftOpenItem[],
    card: FleetAgent | undefined,
    now: number,
): void => {
    const { draft, startFresh } = conversation;
    const listed = items.length === 1 ? (items[0]?.text ?? ``) : items.map((item) => `- ${item.text}`).join(`\n`);
    draft.value = draft.value.trim() === `` ? t(`chat.chatLeftOpen.carryOnWith`, { items: listed }) : `${draft.value}\n\n${listed}`;
    if (items.some((item) => item.kind !== `owner`) && freshOffered(conversation, card, now)) {
        startFresh.value = true;
    }
};
