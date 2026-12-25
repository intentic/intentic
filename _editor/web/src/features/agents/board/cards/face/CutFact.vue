<!-- One step of the facts line's giving order (factCuts.ts): the fact as it reads whole, and in `short` what it falls back
     to once its step is taken; with no `short` it goes altogether. Both forms stay laid out, so the line can be read in one
     pass: the one not shown leaves the flow, against the right edge so its width never reaches past the card. Its parent is
     the positioned box it hangs in. -->
<script setup lang="ts">
import { computed } from "vue";
import type { FactCut, FactCuts } from "./factCuts";

defineOptions({ inheritAttrs: false });

// No `cuts` is a line that gives nothing up (the clock on a row of its own).
const { step, cuts } = defineProps<{ step: FactCut; cuts?: FactCuts | undefined }>();
const slots = defineSlots<{ default?(): unknown; short?(): unknown }>();

const taken = computed(() => cuts?.taken.value.has(step) === true);
const OUT = `invisible absolute right-0 w-max`;
</script>

<template>
    <span v-bind="$attrs" class="empty:hidden" :class="taken ? OUT : ''" :data-cut="step" :data-cut-out="taken ? '' : undefined"><slot /></span>
    <span v-if="cuts !== undefined && slots.short" v-bind="$attrs" :class="taken ? '' : OUT" data-cut-short :data-cut-out="taken ? undefined : ''"><slot name="short" /></span>
</template>
