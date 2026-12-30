<!-- The headline of a screen before the editor, a sentence to a line, each ending on the brand's stop as the site's do; its slot
     is what stands under it, in a sentence or two. -->
<script setup lang="ts">
defineProps<{
    /** Sentences without their full stops. */
    readonly beats: readonly string[];
}>();
</script>

<template>
    <header class="flex flex-col items-center">
        <h1 class="text-[clamp(1.625rem,min(7vw,5.4vh),2.375rem)]/[1.16] font-semibold tracking-[-0.025em] text-content">
            <span v-for="beat in beats" :key="beat" class="block text-balance">{{ beat }}<span class="text-brand-500">.</span></span>
        </h1>
        <p v-if="$slots[`default`]" class="mt-3 max-w-[40ch] text-base text-balance text-muted"><slot /></p>
    </header>
</template>
