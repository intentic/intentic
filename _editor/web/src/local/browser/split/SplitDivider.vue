<!-- WHAT STANDS BETWEEN TWO PANES (2026-12-27): dragged it shares the width out, dragged on to the window's side it puts the pane
     there away, and double-clicked it lets the two go, as the seam between their tabs does. Until then a double-click evened the
     widths out, which the divider does by itself near the middle; that, and what else there is to do to the two, is in its own
     menu. -->
<script setup lang="ts">
import { ContextMenu, ResizeSeam } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, onBeforeUnmount, shallowRef, useTemplateRef } from "vue";
import type { LocalBrowserSide } from "../../../app/environments/localHost";
import { pushedOff } from "./splitLayout";

const { size, between } = defineProps<{
    /** How wide the pane at its left is, and the two together. */
    size: number;
    between: number;
}>();
const emit = defineEmits<{
    /** The pane at its left is to be this wide, or as near to it as it goes. */
    size: [wanted: number];
    swap: [];
    separate: [];
    /** The pane at that side is on its way out, and is once the divider is let go; none is, any more. */
    leaving: [side: LocalBrowserSide | undefined];
    putAway: [side: LocalBrowserSide];
}>();

const t = useT();

let isHeld = false;
const off = shallowRef<LocalBrowserSide>();
const leave = (side: LocalBrowserSide | undefined): void => {
    if (off.value !== side) {
        off.value = side;
        emit(`leaving`, side);
    }
};
const onSize = (wanted: number): void => {
    // By the keyboard it goes as far as it goes.
    leave(isHeld ? pushedOff(between, wanted) : undefined);
    emit(`size`, wanted);
};
const hold = (event: PointerEvent): void => {
    isHeld = event.button === 0;
};
const release = (isDone: boolean): void => {
    const side = off.value;
    isHeld = false;
    leave(undefined);
    if (isDone && side !== undefined) {
        emit(`putAway`, side);
    }
};
onBeforeUnmount(() => release(false));

const even = (): void => emit(`size`, between / 2);
const menu = useTemplateRef<{ show: (event: Event) => void }>(`menu`);
const rows = computed((): MenuItem[] => [
    { label: t(`local.browser.tabPlace.separate`), icon: `separate-tabs`, command: () => emit(`separate`) },
    { label: t(`local.browser.split.swap`), icon: `sync`, command: () => emit(`swap`) },
    { label: t(`local.browser.split.even`), icon: `split-columns`, command: even },
]);
</script>

<template>
    <div
        class="split-divider absolute inset-y-0 flex justify-center bg-canvas"
        @pointerdown.capture="hold"
        @pointerup="release(true)"
        @pointercancel="release(false)"
        @dblclick="emit(`separate`)"
        @keydown.enter="even"
        @contextmenu.prevent="menu?.show($event)"
    >
        <ResizeSeam :model-value="size" :min="0" :max="between" :aria-label="t(`local.browser.split.divider`)" @update:model-value="onSize" />
        <ContextMenu ref="menu" :model="rows" />
    </div>
</template>

<style scoped>
/* PSEUDO-ELEMENTS: a hairline in the middle of the gap, over which the seam lights as it is taken hold of. */
.split-divider::before {
    content: "";
    position: absolute;
    inset-block: 0;
    left: 50%;
    width: 1px;
    translate: -50% 0;
    background: var(--color-line);
}
</style>
