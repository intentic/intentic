<!-- A PLACE THAT SHOWS ONE OF SEVERAL THINGS: a page, a section, what a tab holds. Name what is on it (`at`), and whenever that
     is another thing it is drawn anew behind the one being left, which stays until the next is whole and then fades off it
     (motion/stage.ts). Put a new view, tab or section on one and its first visit looks like every later one: nothing else
     needs saying, here or in the view. What only changes in place (a filter, a page of rows) is not another `at`. -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, Transition, watch } from "vue";
import { createStage, HOLD_MS, standStage } from "../../motion/stage.js";
import type { Scene } from "../../motion/scene.js";
import StageView from "./StageView.vue";

const {
    at,
    by = ``,
    view = ``,
    hold = HOLD_MS,
} = defineProps<{
    /** What is on it. Another name is another view, made from its start. */
    at: string;
    /** What of an address names it (`tab`, `section`), where one does: the shell then leaves that address to this stage. */
    by?: string;
    /** The classes of the box each view is drawn in: a scroller, where each view has its own place to be scrolled to. */
    view?: string;
    /** How long the view being left may stand for what the next still waits for. */
    hold?: number;
}>();

const box = ref<HTMLElement>();
const glass = ref<HTMLElement>();
const stage = createStage(
    () => box.value,
    () => glass.value,
    () => hold,
);
const visit = shallowRef(0);
const scene = shallowRef<Scene>({ isUnseen: false, seenAt: Number.NEGATIVE_INFINITY });
// Before the render that puts the next one up.
watch(
    () => at,
    () => {
        scene.value = stage.change();
        visit.value += 1;
    },
);
let leave: (() => void) | undefined;
onMounted(() => (leave = standStage(() => at)));
onBeforeUnmount(() => {
    leave?.();
    stage.end();
});
</script>

<template>
    <div ref="box" :data-stage="by" class="relative">
        <Transition :css="false" @before-leave="stage.left" @leave="stage.goes" @enter="stage.comes">
            <StageView :key="visit" :scene="scene" :drawn="stage.drawn" :class="view"><slot /></StageView>
        </Transition>
        <!-- Takes what is pressed while the next view is not seen yet: no press was meant for it. -->
        <div ref="glass" hidden class="absolute inset-0 z-[1001]" aria-hidden="true" />
    </div>
</template>
