<!-- Point mode's layer over the live picture (usePointing.ts): it takes every pointer event on the stage, so nothing
     reaches the page, and draws what pointing has found where the picture shows it: the hovered element's box with its
     name, each pick numbered, and the area a drag spans. Boxes are kept in the picture's pixels and placed on the stage
     afresh whenever either changes size (pointGeometry.ts). -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { computed, onBeforeUnmount, onMounted, ref, type StyleValue } from "vue";
import { onStage, type Rect, type Size } from "./pointGeometry";
import type { Pointing } from "./usePointing";

const props = defineProps<{
    pointing: Pointing;
    // The element painting the picture, and the stage this layer covers.
    picture: HTMLElement | undefined;
    stage: HTMLElement | null;
    // The picture's own size in its pixels.
    size: Size;
}>();

// Bumped whenever the stage or the picture changes size, so every box is placed again.
const laidOut = ref(0);
let observer: ResizeObserver | undefined;
onMounted(() => {
    observer = new ResizeObserver(() => (laidOut.value += 1));
    for (const element of [props.stage, props.picture]) {
        if (element !== null && element !== undefined) {
            observer.observe(element);
        }
    }
});
onBeforeUnmount(() => observer?.disconnect());

const place = (rect: Rect | undefined): StyleValue | undefined => {
    void laidOut.value;
    if (rect === undefined || props.picture === undefined || props.stage === null) {
        return undefined;
    }
    const at = onStage(rect, props.picture.getBoundingClientRect(), props.stage.getBoundingClientRect(), props.size);
    return at === undefined ? undefined : { left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px` };
};

const hovered = computed(() => props.pointing.hover.value);
const hoverStyle = computed(() => place(hovered.value?.box));
const dragStyle = computed(() => place(props.pointing.drag.value));
// The hovered element's name goes above its box, or inside it when the box starts at the picture's top edge.
const labelAbove = computed(() => (hovered.value?.box.y ?? 0) > 24);

const down = (event: PointerEvent): void => {
    // A drag that leaves the stage keeps reporting here, so its far corner and its release are not lost.
    if (event.currentTarget instanceof HTMLElement) {
        event.currentTarget.setPointerCapture(event.pointerId);
    }
    props.pointing.down(event);
};
</script>

<template>
    <div
        class="absolute inset-0 z-[3] cursor-crosshair touch-none select-none"
        data-point-layer
        @pointerdown.stop.prevent="down"
        @pointermove.stop="pointing.move"
        @pointerup.stop="pointing.up"
        @pointercancel.stop="pointing.leave"
        @pointerleave="pointing.leave"
        @mousedown.stop.prevent
        @mousemove.stop
        @mouseup.stop
        @click.stop
        @dblclick.stop
        @wheel.stop.prevent
        @contextmenu.stop.prevent
    >
        <div
            v-for="(pick, index) in pointing.picks.value"
            :key="pick.id"
            class="pointer-events-none absolute rounded-sm border-2 border-primary-500"
            :style="place(pick.box)"
        >
            <span :class="ui.disc({ tone: `primary`, solid: true, size: `xs` }, `absolute -left-2.5 -top-2.5 font-semibold shadow`)">
                {{ index + 1 }}
            </span>
        </div>
        <div v-if="hoverStyle && hovered" class="pointer-events-none absolute rounded-sm border border-primary-500 bg-primary-500/10" :style="hoverStyle">
            <span
                class="absolute left-0 max-w-72 truncate rounded bg-primary-500 px-1.5 py-0.5 text-3xs font-medium text-white shadow"
                :class="labelAbove ? '-top-6' : 'top-1 left-1'"
            >
                {{ hovered.label }}
            </span>
        </div>
        <div v-if="dragStyle" class="pointer-events-none absolute border-2 border-dashed border-primary-500 bg-primary-500/10" :style="dragStyle" />
    </div>
</template>
