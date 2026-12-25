import { formatList } from "@intentic/ui";
import { computed } from "vue";
import { useEnvironment } from "../../../../models/sandbox/environment/useEnvironment";
import { useOneSwap } from "../../../../models/sandbox/environment/useOneSwap";
import { useEnvironmentStanding } from "../../environment/environmentStanding";
import { useEnvironmentContents } from "../../environment/useEnvironmentContents";

// WHAT AN UPDATE BRINGS BESIDE THE RELEASE: the approved environment waiting for the same restart (useOneSwap.ts), as the
// swap that brings both and the tools it adds, and a change still waiting for a yes, which this update leaves behind
// unless it is approved first. The tools are read (a probe on the sandbox) only while there are some to name.
export function useUpdateBrings() {
    const { pending, proposal, state } = useEnvironment();
    const { swap, hash } = useOneSwap();
    const { badge } = useEnvironmentStanding();
    const { groups } = useEnvironmentContents(() => swap.value !== undefined);
    const adds = computed(() => groups.value.flatMap((group) => group.items).filter((item) => item.state === `after-rebuild`));
    // The recipe itself, for the lanes that are handed it: the platform's build and the Compose file.
    const recipe = computed(() => (swap.value === undefined ? undefined : pending.value));
    // For the confirmation; absent while the update brings the release alone.
    const names = computed(() => (swap.value === undefined ? undefined : formatList(adds.value.map((item) => item.name))));
    // What it waits for with no release on offer, in Environment's own words.
    const waiting = computed(() => (pending.value === undefined ? undefined : badge.value));
    const credentialsFile = computed(() => state.value?.composeCredentials);
    return { recipe, hash, names, adds, asking: computed(() => proposal.value !== undefined), waiting, credentialsFile };
}
