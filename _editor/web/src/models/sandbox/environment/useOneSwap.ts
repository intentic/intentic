import { hostedBuildPhase } from "@intentic/sandbox-contract/models/needs-you/hosted-build-phase";
import { oneSwapOf } from "@intentic/sandbox-contract/models/needs-you/one-swap";
import { computed } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useSandboxVersion } from "../useSandboxVersion";
import { useHostedBuildStatus } from "./hostedBuildStatus";
import { useEnvironment } from "./useEnvironment";

// ONE RESTART FOR AN APPROVED ENVIRONMENT AND A NEWER RELEASE (the contract's one-swap.ts says which swap brings both), read
// alike by the update card, the Environment card and an environment need's card in the chat, so all three offer the one
// step, "Update now", and none asks for a rebuild beside another's update.
export function useOneSwap() {
    const { state, pending } = useEnvironment();
    const { info, latest, updateAvailable, updateStaged, preparing } = useSandboxVersion();
    const { active } = useSandbox();
    const hosted = computed(() => (active.value?.hosted ? active.value.id : undefined));
    // Asked of the platform only while both wait: what it says decides nothing here otherwise.
    const { build, applied } = useHostedBuildStatus(() => (pending.value !== undefined && updateAvailable.value ? hosted.value : undefined));
    const buildFailed = computed(
        () => pending.value !== undefined && hostedBuildPhase(build.value, applied.value, pending.value.hash, Date.now()).kind === `failed`,
    );
    const swap = computed(() => oneSwapOf({ environment: state.value, info: info.value, hosted: hosted.value !== undefined, buildFailed: buildFailed.value }));
    // The recipe a computer is handed by its hash, where its own update would leave part of it out.
    const hash = computed(() => (swap.value === `rebuild` ? pending.value?.hash : undefined));
    // Still on its way to the computer that swaps it in: nothing to press until it is there.
    const downloading = computed(
        () => swap.value !== undefined && hosted.value === undefined && state.value?.manager !== `compose` && !updateStaged.value && preparing.value !== undefined,
    );
    return { swap, hash, version: latest, staged: updateStaged, downloading, preparing };
}
