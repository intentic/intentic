<script setup lang="ts">
import { computed } from "vue";
import MoveProgressLine from "./MoveProgressLine.vue";
import MoveStrip from "./MoveStrip.vue";
import type { MoveTo } from "./useMoveTo";

// A sandbox's move under the row it was asked from (useMoveTo.ts): the strip that says it before "Move it", then the
// move itself while it runs and its failure until put away. Nothing while neither stands. `strip-only` where the
// surface says the running move beside the value instead (the Overview's "Runs on").

const { moveTo, slug, stripOnly = false } = defineProps<{ moveTo: MoveTo; slug: string | undefined; stripOnly?: boolean }>();

const staged = computed(() => (moveTo.stagedFor(slug) ? moveTo.move.staged.value : undefined));
const plan = computed(() => moveTo.move.plan.value);
const run = computed(() => (slug === undefined ? undefined : moveTo.move.runOf(slug)));
</script>

<template>
    <MoveStrip
        v-if="staged && plan"
        v-model:when-idle="moveTo.move.whenIdle.value"
        :ask="staged"
        :plan="plan"
        @cancel="moveTo.move.cancel"
        @confirm="moveTo.move.confirm"
    />
    <MoveProgressLine v-if="run && !stripOnly" :run="run" @dismiss="moveTo.move.dismiss(slug ?? ``)" />
</template>
