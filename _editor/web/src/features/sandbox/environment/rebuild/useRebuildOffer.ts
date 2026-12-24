import { computed } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { turnInFlight } from "../../../../models/agent-status/agentStatus-standing";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useHostedBuild } from "../../secrets/useHostedBuild";
import { useEnvironment } from "../../../../models/sandbox/environment/useEnvironment";
import { hostedBuildPhase } from "@intentic/sandbox-contract/models/needs-you/hosted-build-phase";
import { useHostedRebuildStart } from "./hostedRebuildStart";

// THE REBUILD A BANNER MAY START BY ITSELF, beside "Rebuild needed", where one press is the whole errand and costs
// nobody anything they were not told: a hosted sandbox (the platform builds it, nothing runs on a computer), its owner
// pressing, no build of it under way or failed (the card says what happened), no proposal still to decide (it would be
// built without it), and no agent mid-turn (the swap at the end restarts the sandbox under it). Anywhere else the
// banner's link to the Environment card's own step is the way (rebuildAnchor.ts).
export function useRebuildOffer() {
    const { isOwner } = useTier();
    const { pending, proposal } = useEnvironment();
    const { active } = useSandbox();
    const hosted = computed(() => (active.value?.hosted ? active.value.id : undefined));
    const { build, applied, rebuild } = useHostedBuild(() => hosted.value);
    const { fleet } = useAgents();
    const { busy, notice, run } = useHostedRebuildStart(rebuild);

    const offered = computed(() => {
        const recipe = pending.value;
        return (
            hosted.value !== undefined &&
            isOwner.value &&
            recipe !== undefined &&
            proposal.value === undefined &&
            hostedBuildPhase(build.value, applied.value, recipe.hash, Date.now()).kind === `idle` &&
            !fleet.value.some(turnInFlight)
        );
    });

    // The content as the daemon shows it; the platform re-hashes it, exactly as the card's own button sends it.
    const start = async (): Promise<void> => {
        const recipe = pending.value;
        if (recipe !== undefined) {
            await run(recipe.hash, recipe.content);
        }
    };

    return { offered, busy, notice, start };
}
