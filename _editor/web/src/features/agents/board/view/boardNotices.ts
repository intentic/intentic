import { watch } from "vue";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useNotifications } from "../../../../workbench/notifications/notifications";

// Every window has one listener, including those with only a chat. Take each refusal as it arrives, even two
// identical ones in the same tick, and let the receipt queue keep it behind any outcome already on screen.
export const startFleetNotices = (): void => {
    const { notice, dismissNotice } = useAgents();
    const { queue } = useNotifications();
    watch(
        notice,
        (message) => {
            if (message !== undefined) {
                dismissNotice();
                queue({ tone: `problem`, title: message });
            }
        },
        { immediate: true, flush: `sync` },
    );
};
