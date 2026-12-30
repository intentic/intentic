<!-- The headline of a screen before the editor, a sentence to a line, each ending on the brand's stop as the site's do. -->
<script setup lang="ts">
const { beats, as = `h1` } = defineProps<{
    /** Sentences without their full stops. */
    readonly beats: readonly string[];
    readonly as?: `h1` | `h2`;
}>();
</script>

<template>
    <component :is="as" class="text-[clamp(1.625rem,min(7vw,5.4vh),2.375rem)]/[1.16] font-semibold tracking-[-0.025em] text-content">
        <span v-for="beat in beats" :key="beat" class="block text-balance">{{ beat }}<span class="text-brand-500">.</span></span>
    </component>
</template>
