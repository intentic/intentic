import { computed } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useTier } from "../../../client/sandbox/useTier";
import { useEnvironment } from "./useEnvironment";
import { rebuildRouteOf } from "./rebuildRoute";

// HOW THE APPROVED CHANGE REACHES THIS SANDBOX, from where the reader sits (rebuild/rebuildRoute.ts), read the same way by the
// Environment card and by an environment need's card in the chat, so the chat's step is the card's step and never a
// second opinion on it. `hosted` is the platform's id for a hosted sandbox, which its builder is asked with.
export function useRebuildRoute() {
    const { canShip: canOperate, isOwner } = useTier();
    const { state, pending, slug, localImage } = useEnvironment();
    const { active } = useSandbox();
    const hosted = computed(() => (active.value?.hosted ? active.value.id : undefined));
    // A base compiled from a checkout rebuilds from that checkout, which applies the approved recipe as well (ic rebases
    // the overlay onto the image it builds). That rebuild lives on the Sandbox tab only.
    const fromCheckout = computed(() => pending.value !== undefined && localImage.value !== undefined && slug.value !== undefined && canOperate.value);
    const route = computed(() =>
        rebuildRouteOf({
            pending: pending.value !== undefined,
            hosted: hosted.value !== undefined,
            owner: isOwner.value,
            composeManaged: state.value?.manager === `compose`,
            fromCheckout: fromCheckout.value,
            slug: slug.value,
        }),
    );
    return { route, pending, slug, hosted };
}
