import type { Alert, AlertAnswer } from "@intentic/sandbox-contract/schemas/alerts";
import { computed } from "vue";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { useTier } from "../../client/sandbox/useTier";
import { rpcKey } from "../../lib/queryKeys";
import { queryClient, UNPERSISTED } from "../../lib/queryPersistence";

// What needs a hand in the active sandbox in the next few minutes, kept fresh by the daemon's push of its `alerts`
// domain. Memory only: an alert from before the page loaded is over. An answer sends words as the owner, so the daemon
// gives both to the operating tier, and nobody below it is asked to read what it would refuse.

interface AlertsRead {
    readonly alerts: readonly Alert[];
    /** How far the sandbox's clock is ahead of this computer's, so a countdown is right on one whose own is not. */
    readonly ahead: number;
}

export const useAlerts = () => {
    const { canShip } = useTier();
    const key = (): unknown[] => rpcKey(`alerts.list`, undefined, UNPERSISTED);
    const { query } = useSandboxQuery({
        queryKey: computed(key),
        queryFn: async (): Promise<AlertsRead> => {
            const { alerts, now } = await sandboxRpc.alerts.list();
            return { alerts, ahead: now - Date.now() };
        },
        enabled: computed(() => canShip.value && supportsRoute(`alerts.list`)),
    });
    const answer = async (id: string, reply: AlertAnswer): Promise<void> => {
        // The sandbox the card came from, named before the answer: the reader may be in another by the time it is taken.
        const answered = key();
        try {
            await sandboxRpc.alerts.answer({ id, answer: reply });
        } finally {
            // Refused too: it was refused because somebody else, or its clock, was first, and the card should say so.
            await queryClient.invalidateQueries({ queryKey: answered });
        }
    };
    return {
        /** Undefined until the sandbox has answered once. */
        read: computed(() => query.data.value?.alerts),
        ahead: computed(() => query.data.value?.ahead ?? 0),
        answer,
    };
};
