import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { nextTick, type Ref, watch } from "vue";
import type { PickerEntry, PickerLane } from "../../../models/conversations/accounts/modelPickerState";

/** The open list a pick made elsewhere is shown in: what it draws, what narrows it, and its cursor. */
export interface OpenList {
    readonly el: Readonly<Ref<HTMLElement | undefined>>;
    readonly rows: Readonly<Ref<readonly PickerEntry[]>>;
    readonly isSelected: (entry: PickerEntry) => boolean;
    readonly query: Ref<string>;
    readonly rail: Ref<string | undefined>;
    readonly lanes: Readonly<Ref<readonly PickerLane[]>>;
    readonly activeIndex: Ref<number>;
    readonly move: (delta: number) => void;
}

/**
 * A PICK MADE BESIDE THE OPEN LIST (an account pressed in Usage left) IS FOLLOWED: its provider's lane leads the list now,
 * so the list goes back to its top with the picked row in view, and a filter or a search still hiding that row gives way.
 * The list's own picks, which it names through `picked`, are left where the pointer made them.
 */
export const useOutsidePick = (provider: () => AgentProvider, list: OpenList): { readonly picked: (to: AgentProvider) => void } => {
    let own: AgentProvider | undefined;
    watch(provider, async (next) => {
        const ours = own === next;
        own = undefined;
        if (ours) {
            return;
        }
        if (!list.rows.value.some(list.isSelected)) {
            list.query.value = ``;
            list.rail.value = list.rail.value === undefined ? undefined : list.lanes.value.find((lane) => lane.providers.includes(next))?.key;
        }
        await nextTick();
        const at = list.rows.value.findIndex(list.isSelected);
        list.el.value?.scrollTo({ top: 0 });
        if (at >= 0) {
            list.activeIndex.value = at;
            list.move(0);
        }
    });
    return {
        picked: (to) => {
            own = to;
        },
    };
};
