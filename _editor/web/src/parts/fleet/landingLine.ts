import { computed, type ComputedRef } from "vue";
import { useLineWithElapsed } from "../../components/progress/useProgress";
import { clockOffset } from "../../models/agent-status/sandboxClock";
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";
import { useVocabulary } from "../../workbench/views/vocabulary";

// "Landing…", and once the land has outlasted a blip, how long it has run ("Landing… · 1m 5s"), counted from when the
// daemon's land began (AgentSummary.landingSince). That instant is the sandbox's: moved by the clock offset
// (sandboxClock.ts) it is counted on this browser's clock, which the shared progress clock reads. A press made here
// that the daemon has not answered yet has no start to count from, and reads "Landing…" alone.
export const useLandingLine = (agent: () => Pick<FleetAgent, "status" | "landingSince">): ComputedRef<string> => {
    const words = useVocabulary();
    const line = useLineWithElapsed(
        () => words.value.landing,
        () => {
            const { status, landingSince } = agent();
            return status === `landing` && landingSince !== undefined ? landingSince + clockOffset.value : undefined;
        },
    );
    return computed(() => line.value ?? words.value.landing);
};
