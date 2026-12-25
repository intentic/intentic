import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useOneSwap } from "../../../models/sandbox/environment/useOneSwap";
import { useRebuildRoute } from "../../../models/sandbox/environment/useRebuildRoute";
import { useLiveApply } from "../../capabilities/connect/hosts/useLiveApply";

// WHAT AN APPROVED CHANGE STILL WAITS FOR, in one word wherever the sandbox is said not to be all in: this card's badge and
// the version card's on Overview. Three answers, and a reader who meets both cards must not meet two of them: the update
// that brings it along, an apply that restarts nothing, or a rebuild.
export function useEnvironmentStanding() {
    const t = useT();
    const { route, hosted, pending, slug } = useRebuildRoute();
    const { applies, wait } = useLiveApply(() => slug.value);
    const { swap, version } = useOneSwap();
    const liveStep = computed(() => route.value === `device` && applies.value);
    const applying = computed(() => liveStep.value && wait.value?.phase === `rebuilding`);
    const withUpdate = computed(() => swap.value !== undefined && !applying.value);
    const label = computed(() => {
        if (withUpdate.value) {
            return t(`sandbox.environmentCard.pendingUpdate`);
        }
        if (!liveStep.value) {
            return t(`sandbox.environmentCard.pendingRebuild`);
        }
        return applying.value ? t(`sandbox.environmentCard.applyingBadge`) : t(`sandbox.environmentCard.readyToApply`);
    });
    // As <StatusBadge> takes it.
    const badge = computed(() =>
        applying.value
            ? ({ variant: `info`, icon: `spinner`, spin: true, label: label.value } as const)
            : ({ variant: `warning`, icon: undefined, spin: false, label: label.value } as const),
    );
    return { route, hosted, pending, liveStep, applying, withUpdate, version, badge };
}
