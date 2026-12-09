import { hostRunningSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { DEVICE_FEATURE_LIVE_APPLY, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { computed } from "vue";
import { useDevices } from "../../../../models/sandbox/devices/useDevices";
import { useEnvironment } from "../../../../models/sandbox/environment/useEnvironment";
import { useOperation } from "../../../../workbench/operations/operations";
import { useRebuildWhenIdle } from "../../../capabilities/connect/hosts/useRebuildWhenIdle";
import { liveApplyOffered } from "./liveApply";

// The live step's state and its press (liveApply.ts says when it is drawn). The apply itself is the sandbox's, asked
// through the same rebuild-when-idle route the Rebuild button's wait uses, with `live`: it hands it to the device at
// once and reads back off /environment while it runs, so a page closed meanwhile loses nothing.
export function useLiveApply(slug: () => string | undefined) {
    const { state } = useEnvironment();
    const { devices } = useDevices({ poll: false });
    const idle = useRebuildWhenIdle();
    const host = computed(() => hostRunningSandbox(devices.value, slug()));
    const able = computed(() => {
        const id = host.value;
        return deviceSupports(id === undefined ? undefined : devices.value.find((device) => device.hostId === id)?.facts, DEVICE_FEATURE_LIVE_APPLY);
    });
    // The sandbox's live apply: being applied, or refused until dismissed.
    const wait = computed(() => (idle.wait.value?.live === true ? idle.wait.value : undefined));
    const offered = computed(() =>
        liveApplyOffered({ eligible: state.value?.liveApply?.eligible === true, host: host.value, able: able.value, underway: wait.value !== undefined }),
    );
    // The ask itself, kept in the operations ledger so a refusal of the ask (not of the apply) is said beside the button.
    const asking = useOperation(() => `sandbox/${slug() ?? ``}/live-apply`);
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
    return { offered, wait, asking, apply, dismiss };
}
