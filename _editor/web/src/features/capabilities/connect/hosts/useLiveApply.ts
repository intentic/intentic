import { hostRunningSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { DEVICE_FEATURE_LIVE_APPLY, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { computed } from "vue";
import { useDevices } from "../../../../models/sandbox/devices/useDevices";
import { useEnvironment } from "../../../../models/sandbox/environment/useEnvironment";
import { useOneSwap } from "../../../../models/sandbox/environment/useOneSwap";
import { operationRunning, useOperation } from "../../../../workbench/operations/operations";
import { SWAP } from "./sandboxSwap";
import { useRebuildWhenIdle } from "./useRebuildWhenIdle";
import { liveApplyOffered } from "./liveApply";

// The live step's state and its press (liveApply.ts says when it is drawn). The apply itself is the sandbox's, asked
// through the same rebuild-when-idle route the Rebuild button's wait uses, with `live`: it hands it to the device at
// once and reads back off /environment while it runs, so a page closed meanwhile loses nothing.
export function useLiveApply(slug: () => string | undefined) {
    const { state } = useEnvironment();
    const { devices } = useDevices({ poll: false });
    const idle = useRebuildWhenIdle();
    const { swap } = useOneSwap();
    const host = computed(() => hostRunningSandbox(devices.value, slug()));
    const able = computed(() => {
        const id = host.value;
        return deviceSupports(id === undefined ? undefined : devices.value.find((device) => device.hostId === id)?.facts, DEVICE_FEATURE_LIVE_APPLY);
    });
    // The sandbox's live apply: being applied, or refused until dismissed.
    const wait = computed(() => (idle.wait.value?.live === true ? idle.wait.value : undefined));
    // Not with a newer release waiting as well: the update brings the change with it, and the computer refuses to apply a
    // recipe onto a sandbox whose image has moved on under it.
    const offered = computed(() =>
        liveApplyOffered({
            eligible: state.value?.liveApply?.eligible === true && swap.value === undefined,
            host: host.value,
            able: able.value,
            underway: wait.value !== undefined,
        }),
    );
    // The ask itself, kept in the operations ledger so a refusal of the ask (not of the apply) is said beside the button.
    const asking = useOperation(() => `sandbox/${slug() ?? ``}/live-apply`);
    // The container is being replaced right now: a swap pressed anywhere (HostRecreate's, shared by every surface), or one
    // the sandbox started by itself. There is nothing to press until it lands.
    const held = computed(() => (idle.wait.value?.live === true ? undefined : idle.wait.value?.phase));
    const swapping = computed(() => operationRunning(SWAP(slug() ?? ``).key) || held.value === `rebuilding`);
    // A rebuild already on its way, going or held for idle agents: the apply steps aside rather than racing the container it
    // would put the change into.
    const rebuilding = computed(() => swapping.value || held.value === `waiting`);
    const apply = async (hash: string, what: string, failed: string): Promise<void> => {
        const id = host.value;
        if (id === undefined || asking.busy.value) {
            return;
        }
        await asking.run({ what, failed, quiet: true, task: () => idle.ask(id, hash, true) });
    };
    const dismiss = async (): Promise<void> => {
        asking.dismiss();
        await idle.cancel();
    };
    // Whether the step on offer is an apply, for the words around it (the card's badge, the need's line, the rail's row): a
    // refused one, or a rebuild already on its way, leaves the rebuild as the step.
    const applies = computed(() => offered.value && wait.value?.phase !== `failed` && !rebuilding.value);
    return { offered, applies, wait, asking, swapping, rebuilding, apply, dismiss };
}
