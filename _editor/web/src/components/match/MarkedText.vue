<!-- A text with every occurrence of the filter's term lit, under the case rule the search used. -->
<script setup lang="ts">
import { computed } from "vue";
import { markSegments } from "../../lib/markSegments";

const { text, needle, matchCase = false } = defineProps<{
    text: string;
    // Case-folded already, unless `matchCase`.
    needle: string;
    matchCase?: boolean | undefined;
}>();
const runs = computed(() => markSegments(text, needle, matchCase));
</script>

<template>
    <span v-for="(run, at) in runs" :key="at" :class="run.hit ? 'rounded-sm bg-primary-600/30 text-content' : ''">{{ run.text }}</span>
</template>
