import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { type Component, computed, type ComputedRef, defineComponent, h } from "vue";
import type { AccessReason } from "../client/sandbox/access/accessReason";
import { type AccessRoute, useAccess } from "../client/sandbox/access/useAccess";
import { useOrgPolicy } from "../client/sandbox/access/useOrgPolicy";
import AccessGate from "./access/AccessGate.vue";

// A PLACE HELD FOR MAINTAINERS (Capabilities, the terminal): whether this reader may open it, and if not, why. Asked of
// the tier the platform already reports, so an owner's page opens without waiting on the access check, and of the
// check itself (`route`, when the place maps to one) once that has loaded, so the gate says what the daemon would.
//
// Three answers: `open` mounts the place; a reason draws the gate in its place, never the place itself, whose reads
// would only be refused; neither while the tier is not known yet, or for a guest, whose fence moves it elsewhere
// (shell/guestFence.ts) and which must not see a gate on its way there.

const MAINTAINERS: AccessReason = { kind: `tier`, floor: `maintainer` };

export interface HeldPlace {
    readonly open: ComputedRef<boolean>;
    readonly refused: ComputedRef<AccessReason | undefined>;
}

const placeHeldBy = (refusal: () => AccessReason | undefined): HeldPlace => {
    const access = useAccess();
    const maintainer = computed(() => access.tier.value !== undefined && tierAtLeast(access.tier.value, `maintainer`));
    const refused = computed<AccessReason | undefined>(() => {
        const tier = access.tier.value;
        if (tier === undefined || tier === `guest`) {
            return undefined;
        }
        return refusal() ?? (maintainer.value ? undefined : MAINTAINERS);
    });
    return { open: computed(() => maintainer.value && refused.value === undefined), refused };
};

const useHeldPlace = (route: AccessRoute): HeldPlace => {
    const access = useAccess();
    return placeHeldBy(() => access.refusal(route));
};

// A terminal is one such place, and one its organisation may keep to its admins (policy `terminal`): its socket's ticket
// is redeemed at the maintainer tier and under that rule (sandbox terminal/terminal-plan.ts), which no route's floor says.
const terminalRefusal = (): (() => AccessReason | undefined) => {
    const { policy, terminalsHeld } = useOrgPolicy();
    return () => (terminalsHeld.value && policy.value !== undefined ? { kind: `org`, org: policy.value.orgName, section: `terminal` } : undefined);
};

export const useHeldTerminal = (): HeldPlace => placeHeldBy(terminalRefusal());

/**
 * A routed view held for maintainers: the view itself for one, the gate naming `place` for anyone below. For the
 * router's lazy loaders, which hand over the view's module, so the gate costs no file of its own per page.
 */
export const heldView = (view: Component, place: () => string, route: AccessRoute) => ({
    default: defineComponent({
        name: `HeldView`,
        inheritAttrs: false,
        setup(_, { attrs }) {
            const { open, refused } = useHeldPlace(route);
            return () => {
                if (open.value) {
                    return h(view, attrs);
                }
                const reason = refused.value;
                return reason === undefined ? null : h(AccessGate, { reason, place: place() });
            };
        },
    }),
});

/**
 * Whether a door to the place belongs on screen (a rail tile, a palette entry, a menu row): not for a guest, and not
 * once the tier is known to be below it. Drawn while nothing is known yet, as a maintainer's would be, so an owner's
 * rail never flickers; the place itself still waits (`useHeldPlace`).
 */
const doorTo = ({ refused }: HeldPlace): ComputedRef<boolean> => {
    const access = useAccess();
    return computed(() => access.tier.value !== `guest` && refused.value === undefined);
};
export const useHeldDoor = (route: AccessRoute): ComputedRef<boolean> => doorTo(useHeldPlace(route));
export const useTerminalDoor = (): ComputedRef<boolean> => doorTo(useHeldTerminal());

/**
 * Whether the person is known to be refused a terminal, for code that runs on a press rather than in a component (a menu
 * built when it opens).
 */
export const terminalRefused = (): boolean => {
    const tier = useAccess().tier.value;
    return tier !== undefined && (!tierAtLeast(tier, `maintainer`) || terminalRefusal()() !== undefined);
};
