import { computed, type ComputedRef } from "vue";
import { useAccessProfiles } from "../../../models/sandbox/access/useAccessProfiles";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { Tip } from "@intentic/ui";
import { reachOf, reachTip } from "./roleReach";

/** The lens's folder list, as the tooltip on the lit funnel says it, for the card the lens reads as (none: no tip). */
export const useLensTip = (card: ComputedRef<Role | undefined>): ComputedRef<Tip | undefined> => {
    const { profiles } = useAccessProfiles();
    return computed(() => (card.value === undefined ? undefined : reachTip(card.value.label ?? card.value.id, reachOf(card.value, profiles.value))));
};
