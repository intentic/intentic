<script setup lang="ts">
import type { Cross } from "@intentic/ui";
import MovePicker from "./MovePicker.vue";
import type { MoveTo } from "./useMoveTo";

// The board's "Move to…" picker for a surface that offers it one sandbox at a time (useMoveTo.ts): a machine's page, the
// Overview. Opened where the surface asked, closed by a pick that stages the move.

const { moveTo, cross = `end` } = defineProps<{ moveTo: MoveTo; cross?: Cross }>();
</script>

<template>
    <MovePicker
        v-model="moveTo.picker.open.value"
        :anchor="moveTo.picker.anchor.value"
        :name="moveTo.picker.name.value"
        :targets="moveTo.picker.targets.value"
        :cross="cross"
        @pick="moveTo.pick"
    />
</template>
