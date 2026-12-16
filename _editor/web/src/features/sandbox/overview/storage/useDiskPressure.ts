import { computed } from "vue";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { useTier } from "../../../../client/sandbox/useTier";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useStorageClean } from "./storageClean";

// The daemon's disk-pressure watch, as the attention list reads it: how full the history volume is, what the sandbox
// already removed to make room, and the one press that removes the rest of the settled checkouts' build output. The
// daemon pushes the `disk` domain when the level moves, so this never polls.

export function useDiskPressure() {
    const { canShip } = useTier();
    // Maintainer-floored at the daemon, like the Disk card, and absent from a daemon older than the watch.
    // compat(daemon<1.391.0): the system.diskPressure route
    const available = computed(() => canShip.value && supportsRoute(`system.diskPressure`));
    const { query } = useSandboxQuery({ ...rpcQuery(`system.diskPressure`), enabled: available });
    // The Disk card's own clean, started the card's way (storageClean.ts), so the card opened meanwhile holds its buttons
    // and says what went; not the card's composable itself, whose report read would follow the attention list onto
    // every page.
    const { cleaning, clean: cleanCategories } = useStorageClean();
    const pressure = computed(() => (available.value ? query.data.value : undefined));
    const clean = async (): Promise<void> => {
        if (await cleanCategories([`buildOutputs`])) {
            await query.refetch();
        }
    };
    return { pressure, cleaning: cleaning.busy, cleanNotice: cleaning.failure, clean };
}
