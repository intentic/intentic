import { computed, type Ref } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { useAgents } from "../../../../models/fleet/useAgents";
import { landStripOf } from "./landStrip";

// One pane's land strip and the card it speaks for: read by the dock that draws it (ChatPaneLines) and by the composer
// under it, which does not say again what the strip already says (composerSet.ts `landSaid`).
export const usePaneLandStrip = (conversation: Readonly<Ref<Conversation>>, streaming: Readonly<Ref<boolean>>) => {
    const { agentById } = useAgents();
    const { canShip, canReview } = useTier();
    return computed(() => {
        const agent = agentById(conversation.value.conversationId);
        const strip = landStripOf(agent, {
            canAct: canShip.value || canReview.value,
            streaming: streaming.value,
            elsewhere: conversation.value.box.value !== undefined,
        });
        return agent === undefined || strip === undefined ? undefined : { agent, strip };
    });
};
