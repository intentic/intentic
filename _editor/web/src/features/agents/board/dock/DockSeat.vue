<!-- A seat of the strip for a selected card out of sight: a line of no height at one edge of a lane, or of the page the lanes
     are stacked in. It asks for itself whether the strip stands here, so one coming or going draws this seat again and not
     the board with every lane in it. -->
<script setup lang="ts">
import { computed } from "vue";
import SelectionDock from "./SelectionDock.vue";
import type { Docked } from "./selectionDock";

const { at, titled, edge, lane } = defineProps<{
    /** Whether the strip stands at an edge, of a lane or (none named) of the page. */
    at: (edge: Docked[`edge`], lane?: Docked[`lane`]) => boolean;
    /** What the selected card is called. */
    titled: () => string;
    edge: Docked[`edge`];
    lane?: Docked[`lane`];
    wordless?: boolean;
}>();
const emit = defineEmits<{ show: [] }>();
// What it says and whether it stands, by their answers: a board that folds asks every seat again, and most say the same.
const title = computed(() => (at(edge, lane) ? titled() : undefined));
</script>

<template>
    <div v-if="title !== undefined" class="z-20 h-0"><SelectionDock :title="title" :edge="edge" :wordless="wordless" @show="emit(`show`)" /></div>
</template>
