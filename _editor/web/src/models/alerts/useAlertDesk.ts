import { type Alert, isOpenAlert } from "@intentic/sandbox-contract/schemas/alerts";
import { computed, shallowRef } from "vue";
import { frontAlert, missedAlerts } from "./alertDesk";
import { useAlerts } from "./useAlerts";

// the failed and missed alerts put away in this window; a missed one is put away in the sandbox too, for this person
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
        /** Those that ran out unseen, shown once nothing stands in front. */
        missed: computed(() => missedAlerts(alerts.value, away.value)),
        putAway: (gone: readonly Alert[]): void => {
            away.value = new Set([...away.value, ...gone.map(({ id }) => id)]);
            for (const { id } of gone.filter((alert) => alert.missed === true)) {
                // Lost on the way, it stands again in the next window, which is the safe side to fail on.
                void answer(id, { kind: `seen` }).catch(() => undefined);
            }
        },
    };
};
