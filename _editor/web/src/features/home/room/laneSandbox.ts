import { computed, type ComputedRef } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import type { HomeLane } from "../../../models/home/requests/homeLanes";

/** The other sandbox a piece of work runs in, by the name and mark its tile has; by its contact's name where it is on another account. */
export const useLaneSandbox = (lane: () => HomeLane): ComputedRef<{ readonly name: string; readonly image: string | null } | undefined> => {
    const { sandboxes } = useSandbox();
    return computed(() => {
        const { sandbox } = lane();
        const box = sandboxes.value.find(({ id }) => id === sandbox?.id);
        return sandbox === undefined ? undefined : { name: box?.name ?? sandbox.name, image: box?.image ?? null };
    });
};
