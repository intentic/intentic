<!-- ONE STEP, ON ONE LINE: what it does at the start, its presses at the end, so a card's width is used and a column of steps
     lines up. Where there is not room for both, the presses take a line of their own under the words. With no words of its
     own (a chat card already said them) it is the presses alone. -->
<script setup lang="ts">
import type { VNode } from "vue";

const slots = defineSlots<{
    /** What the step does (StepLead.vue). */
    lead?: () => VNode[];
    default?: () => VNode[];
}>();
</script>

<template>
    <div class="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div v-if="slots.lead" class="min-w-0 grow basis-56"><slot name="lead" /></div>
        <div v-if="slots.default" class="flex flex-wrap items-center gap-2 empty:hidden"><slot /></div>
    </div>
</template>
