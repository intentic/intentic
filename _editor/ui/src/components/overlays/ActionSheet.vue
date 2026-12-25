<!-- A phone's menu of presses in a <BottomSheet>, the touch twin of <ContextMenu>: a thumb-high row each, its icon, words and note. -->
<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { overlayBackSettled } from "../../composables/useBackDismiss.js";
import BottomSheet from "../layout/BottomSheet.vue";
import type { ActionItem } from "./actionItem.js";
import SheetRow from "./SheetRow.vue";

const { actions, from } = defineProps<{
    actions: readonly ActionItem[];
    header?: string;
    /** The element that opened the sheet, handed to the chosen press in place of the sheet's own row, which is gone by then. */
    from?: HTMLElement | undefined;
}>();

const open = defineModel<boolean>({ required: true });
const menuEl = ref<HTMLElement>();

// THE PRESS RUNS ONCE THE SHEET HAS GONE AND ITS BACK TRAVERSAL HAS SETTLED. Under reduced motion PrimeVue's
// `after-hide` fires synchronously on a 0s leave, before `useBackDismiss`'s `history.back()` lands: awaiting
// `overlayBackSettled()` keeps a press that opens another overlay from being popped by this sheet's own Back.
let chosen: ActionItem | undefined;
const choose = (action: ActionItem): void => {
    if (action.disabled === true) {
        return;
    }
    chosen = action;
    open.value = false;
};
const afterHide = async (): Promise<void> => {
    const action = chosen;
    chosen = undefined;
    if (action === undefined) {
        return;
    }
    await overlayBackSettled();
    const view = document.defaultView ?? window;
    action.run(from ?? (document.activeElement instanceof view.HTMLElement ? document.activeElement : document.body));
};

const enabledItems = (): HTMLButtonElement[] => [...(menuEl.value?.querySelectorAll<HTMLButtonElement>(`[role="menuitem"]:not(:disabled)`) ?? [])];

// Focus the first enabled row on open so keyboard users land inside the menu rather than staying on the trigger.
watch(
    open,
    (isOpen) => {
        if (isOpen) {
            void nextTick(() => enabledItems()[0]?.focus({ preventScroll: true }));
        }
    },
    { flush: `post` },
);

const onKeydown = (event: KeyboardEvent): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) {
        return;
    }
    const items = enabledItems();
    if (items.length === 0) {
        return;
    }
    const current = items.indexOf(event.target as HTMLButtonElement);
    let next: number | undefined;
    switch (event.key) {
        case `ArrowDown`:
            next = current === -1 ? 0 : (current + 1) % items.length;
            break;
        case `ArrowUp`:
            next = current === -1 ? items.length - 1 : (current - 1 + items.length) % items.length;
            break;
        case `Home`:
            next = 0;
            break;
        case `End`:
            next = items.length - 1;
            break;
        default:
            return;
    }
    event.preventDefault();
    items[next]?.focus();
};
</script>

<template>
    <BottomSheet v-model="open" :header="header" @after-hide="afterHide">
        <!-- The stop is on this element: the sheet is drawn inside whatever opened it, and a tap here must not also press that (a card opens its agent). -->
        <div ref="menuEl" class="flex flex-col gap-0.5" role="menu" @click.stop @keydown="onKeydown">
            <!-- What stands over the rows (a message's quick reactions): `choose` runs a press as a row's is run. -->
            <slot :choose="choose" />
            <SheetRow
                v-for="action in actions"
                :key="action.id"
                :label="action.label"
                :icon="action.icon"
                :note="action.note"
                :danger="action.danger"
                :disabled="action.disabled"
                @click="choose(action)"
            />
        </div>
    </BottomSheet>
</template>
