<!-- WHERE A THING COMES TO STAND, DRAWN: the page as it will be, a column for each tab side by side, the new one filled in. What
     the + offers beside each thing and says at its foot is this one picture, so it is read once. -->
<script setup lang="ts">
import { computed } from "vue";

const { columns = 1, at = 0 } = defineProps<{
    /** How many stand there with the new one among them. */
    columns?: number;
    /** Which of them, from the left, it is. */
    at?: number;
}>();

const WIDTH = 17;
const boxes = computed(() => {
    const width = (WIDTH - (columns - 1)) / columns;
    return Array.from({ length: columns }, (_, nth) => ({ x: 0.5 + nth * (width + 1), width, isNew: nth === at }));
});
</script>

<template>
    <svg class="ui-icon" style="aspect-ratio: 18 / 14" viewBox="0 0 18 14" fill="none" aria-hidden="true">
        <rect
            v-for="(box, nth) in boxes"
            :key="nth"
            :x="box.x"
            y="0.5"
            :width="box.width"
            height="13"
            rx="2"
            stroke="currentColor"
            :fill="box.isNew ? `currentColor` : `none`"
            :opacity="box.isNew ? 1 : 0.55"
        />
    </svg>
</template>
