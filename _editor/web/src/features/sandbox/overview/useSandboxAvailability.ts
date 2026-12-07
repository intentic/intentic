import { useNow } from "@intentic/ui/async";
import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from "vue";
import { isBlocked } from "../../../client/sandbox/connection";
import { sandboxAvailability, type SandboxAvailability } from "./availability";
import { sandboxWaking } from "../../../client/sandbox/wake/sandboxWaking";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { daemonReady } from "../../../client/sandbox/useDaemonBoot";
import { useVisibleOutage } from "../gates/useVisibleOutage";
import { sandboxSeemsAlive } from "../diagnosis/useDiagnosis";

/* Component-scoped because useNow registers disposal with the caller's Vue scope. `whileHidden` keeps its clock going while
   the window is out of sight, for a reading shown there (the browser tab's title); every other one stands still unseen. */
export const useSandboxAvailability = (
    established?: MaybeRefOrGetter<boolean>,
    { whileHidden = false }: { whileHidden?: boolean } = {},
): ComputedRef<SandboxAvailability> => {
    const { active, connection, activeWakeRefused } = useSandbox();
    const hasEstablishedView = computed(() => connection.value.everOnline || (established !== undefined && toValue(established)));
    // The clock also runs for a first connect that hasn't established: `detached` is a state a sandbox reaches by
    // elapsing, and a box that never painted is exactly the one that used to spin forever.
    const timing = computed(
        () => connection.value.phase !== "online" && connection.value.failure !== undefined && !isBlocked(connection.value.failure),
    );
    const now = useNow(timing, 1000, { whileHidden });
    // The removal the machine reported; a platform fact, not a transport one, so it arrives beside the connection.
    const removed = computed(() => (active.value?.removedAt ?? null) !== null);
    // A page woken from sleep spent none of its hidden time waiting, so that time never reads as "busy".
    const { hidden } = useVisibleOutage();
    const waking = computed(() => sandboxWaking(active.value, connection.value, now.value, activeWakeRefused.value !== undefined));
    return computed(() =>
        sandboxAvailability(
            connection.value,
            daemonReady.value,
            hasEstablishedView.value,
            now.value,
            removed.value,
            hidden.value,
            sandboxSeemsAlive(now.value),
            waking.value,
        ),
    );
};
