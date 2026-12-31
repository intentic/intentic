import { type Ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { AGENT_VIEW, mobileChatPath, WHOLE_VIEW } from "../../../../lib/routes/phoneScreens";
import { openConversation } from "../../../../models/conversations/panel/useChat-reveal";
import { useChat } from "../../../../models/conversations/run/useChat";
import { askConversationSettings } from "../../../../models/fleet/presses/conversationSettings";
import { askUndoLanded } from "../../../../models/fleet/presses/undoLanded";
import { useAgents } from "../../../../models/fleet/useAgents";
import { askConversationShare } from "../../../../models/share-links/shareLinkAsk";

/* A PRESS THE ANDROID APP LEAVES THIS PAGE TO FINISH. Some of an agent's menu (nativeMenu.ts) opens a dialog only this
   page draws, and an earlier chat no card stands for (nativeEarlier.ts) is one only this page can open. The app shows
   the agent's page with the press named in its address, and it is begun once the page is there. */

/** The query key naming the press an agent's page opens on, in the app. */
export const AGENT_ACT = `act`;
/** The id in the address is a stored session's rather than an agent's. */
export const SESSION_ACT = `session`;

export const useNativeActs = (known: Readonly<Ref<boolean>>): void => {
    const route = useRoute();
    const router = useRouter();
    const { agentById } = useAgents();
    const { active } = useChat();
    const whole = (id: string): string => `${mobileChatPath(id)}?${AGENT_VIEW}=${WHOLE_VIEW}`;
    watch(
        [() => route.query[AGENT_ACT], known],
        async ([act, ready]) => {
            const id = route.params[`id`];
            if (typeof act !== `string` || typeof id !== `string` || !ready) {
                return;
            }
            if (act === SESSION_ACT) {
                openConversation(id);
                await router.replace(whole(active.value.conversationId));
                return;
            }
            // Begun once: a reload, or the way back to this page, does not begin it again.
            await router.replace(whole(id));
            const agent = agentById(id);
            if (agent === undefined) {
                return;
            }
            if (act === `share`) {
                void askConversationShare(id, agent.title);
            } else if (act === `settings`) {
                askConversationSettings(agent);
            } else if (act === `undo`) {
                askUndoLanded(agent);
            }
        },
        { immediate: true },
    );
};
