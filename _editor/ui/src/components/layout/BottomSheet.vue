<!-- Mobile action sheet: a PrimeVue Drawer docked to the bottom edge, the touch replacement for Popover/ContextMenu. -->
<script setup lang="ts">
import Drawer from "primevue/drawer";
import { computed, ref, useId, watch } from "vue";
import { useOverlayLeave } from "../../composables/leaveAsk.js";
import { useBackDismiss } from "../../composables/useBackDismiss.js";
import { useSheetDrag } from "../../composables/useSheetDrag.js";
import { provideSurfaceGround } from "../overlays/surfaceGround.js";

// `headerId` names the title, for content that labels a group after it (ResponsiveOverlay's `titleId`).
const { header, headerId } = defineProps<{ header?: string; headerId?: string }>();
const fallbackId = useId();
const titleId = computed(() => (header ? (headerId ?? fallbackId) : undefined));

// A popover and a sheet are a surface: what lies on them draws none of its own (surfaceGround.ts).
provideSurfaceGround();
const visible = defineModel<boolean>({ required: true });

// However it is put away, a form in it holding a secret asks first (leaveAsk.ts).
const { asks, leave } = useOverlayLeave();
const dismiss = (): void => leave(() => (visible.value = false));
useBackDismiss(computed({ get: () => visible.value, set: dismiss }), asks);

// THE DRAWER EXISTS FROM ITS FIRST OPENING ON. A phone mounts dozens of closed sheets (three on every board card, ten
// behind a chat's composer), and each closed PrimeVue Drawer is still a component with its theme, passthrough and
// portal set up; a sheet nobody opened costs nothing this way. Mounting it already visible still slides it in, since
// the Drawer's transition is `appear`. Kept once opened, so closing plays its leave transition and reopening is instant.
const opened = ref(visible.value);
watch(visible, (now) => {
    if (now) {
        opened.value = true;
    }
});

// The grab handle and the header move the sheet, by any pointer: drawn but inert, a handle reads as broken. So does the
// content, pulled down from its very top.
const drag = useSheetDrag({ close: dismiss, isOpen: () => visible.value });
const scroller = ref<HTMLElement>();
watch(scroller, (el, _was, onCleanup) => {
    if (el) {
        onCleanup(drag.listen(el));
    }
});
</script>

<template>
    <Drawer
        v-if="opened"
        :visible="visible"
        position="bottom"
        :show-close-icon="false"
        :block-scroll="true"
        class="!h-auto !max-h-panel-xl !rounded-t-2xl !border-x-0 !border-b-0 !border-t !border-line !bg-card"
        :pt="{
            root: { 'data-area': `sheet`, role: `dialog`, 'aria-labelledby': titleId },
            header: { class: `!hidden` },
            content: { class: `flex min-h-0 flex-col !overflow-hidden !p-0` },
        }"
        @update:visible="(up: boolean) => (up ? (visible = true) : dismiss())"
    >
        <!-- `touch-none`: the browser must not read the drag as a scroll, or the sheet never sees the move. The handle bar
     is its `::before`: drawn, never in the accessibility tree. -->
        <div
            class="shrink-0 cursor-grab touch-none select-none pb-2 pt-1 before:mx-auto before:mt-2 before:block before:h-1 before:w-9 before:rounded-full before:bg-line-strong active:cursor-grabbing"
            @pointerdown="drag.grip.down"
            @pointermove="drag.grip.move"
            @pointerup="drag.grip.up"
            @pointercancel="drag.grip.up"
        >
            <div v-if="header" :id="titleId" class="px-4 pt-3 text-sm font-semibold text-content">{{ header }}</div>
        </div>
        <!-- THE ONE SCROLLER IN THE SHEET. It must be the element that overflows: `overscroll-behavior: contain` on a scroll
     container that cannot scroll swallows the finger instead of chaining to whatever can, which is how every tall
     sheet (model picker, chats) stopped moving under touch while the Drawer's own content box held the overflow. Never
     sideways: a row's 44px touch target (`touch-target`) reaching past the sheet's edge made the whole sheet slide under
     a diagonal swipe; what is wide scrolls in a box of its own. -->
        <div
            ref="scroller"
            class="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2"
            style="overscroll-behavior: contain"
        >
            <slot />
        </div>
    </Drawer>
</template>
