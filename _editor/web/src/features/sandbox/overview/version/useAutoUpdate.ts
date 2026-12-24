import type { AutoUpdateInput } from "@intentic/sandbox-contract/schemas/updates";
import { computed } from "vue";
import { rpcPrefix } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { useTier } from "../../../../client/sandbox/useTier";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { NOT_NOW_MS, notTodayUntil } from "./autoUpdate";
import { useMyNames } from "../../../../models/sandbox/quiet/useWaitLines";
import { useSandboxVersion } from "../../../../models/sandbox/useSandboxVersion";

// The owner's hands on an update that takes itself: the switch, a pause, and "now". Each answer is the daemon's own
// state afterwards, and /info is read again rather than patched, so the card redraws from the daemon's word. The daemon
// pushes every move of its own (the `update` runtime domain), so nothing here polls.
export function useAutoUpdate() {
    const { info } = useSandboxVersion();
    // Maintainer-floored at the daemon, like the update itself; anyone else reads the state and changes nothing.
    const { canShip } = useTier();

    const auto = computed(() => info.value?.autoUpdate);
    // Present on /info only where this sandbox can update itself, and only from a daemon that serves the route.
    const served = computed(() => auto.value !== undefined && supportsRoute(`system.autoUpdate`));
    const canSteer = computed(() => served.value && canShip.value);
    const me = useMyNames();

    const configure = async (input: AutoUpdateInput): Promise<void> => {
        await sandboxRpc.system.autoUpdate(input);
        await queryClient.invalidateQueries({ queryKey: rpcPrefix(`system.info`) });
    };

    return {
        auto,
        served,
        canSteer,
        me,
        setEnabled: (enabled: boolean): Promise<void> => configure({ enabled }),
        notToday: (): Promise<void> => configure({ pausedUntil: notTodayUntil(Date.now()) }),
        notNow: (): Promise<void> => configure({ pausedUntil: Date.now() + NOT_NOW_MS }),
        resume: (): Promise<void> => configure({ pausedUntil: null }),
        applyNow: (): Promise<void> => configure({ applyNow: true }),
    };
}
