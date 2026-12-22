import { isOpenAlert } from "@intentic/sandbox-contract/schemas/alerts";
import { computed, shallowRef } from "vue";
import { frontAlert } from "./alertDesk";
import { useAlerts } from "./useAlerts";

// allow(module-state): the failed alerts put away in this window; the sandbox forgets each a few minutes later
const away = shallowRef<ReadonlySet<string>>(new Set());

/** The alert in front of the reader and what they can do with it: one reading for the card, the lane and the tab. */
export const useAlertDesk = () => {
    const { read, ahead, answer } = useAlerts();
    const alerts = computed(() => read.value ?? []);
    return {
        read,
        ahead,
        answer,
        front: computed(() => frontAlert(alerts.value, away.value)),
        /** How many still wait on a hand, the one in front included. */
        waiting: computed(() => alerts.value.filter(isOpenAlert).length),
        putAway: (id: string): void => {
            away.value = new Set([...away.value, id]);
        },
    };
};
