import { computed, type ComputedRef, shallowRef } from "vue";

// allow(module-state): the dialogs on screen, oldest first; PrimeVue hands one Escape to every open one, and it closed them all
const up = shallowRef<readonly symbol[]>([]);

/** A dialog's place among those on screen: one with a newer dialog over it is not Escape's to close. */
export const useModalStack = (): { readonly covered: ComputedRef<boolean>; readonly opened: () => void; readonly closed: () => void } => {
    const self = Symbol(`modal`);
    const closed = (): void => {
        up.value = up.value.filter((entry) => entry !== self);
    };
    return {
        // False for one not on the list yet: PrimeVue listens for Escape only where the dialog may be closed by it as it opens.
        covered: computed(() => up.value.includes(self) && up.value.at(-1) !== self),
        opened: () => {
            closed();
            up.value = [...up.value, self];
        },
        closed,
    };
};
