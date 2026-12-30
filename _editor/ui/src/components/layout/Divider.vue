<!-- A hairline with a word in it: "or" between two ways, the day in a transcript, where one thread ends and the next begins.
     Its word stands in the middle, or at an end with the line running on to the other. -->
<script setup lang="ts">
const { word, at = `center`, tone = `line` } = defineProps<{
    /** Plain words; the slot takes a glyph or a control beside them. */
    word?: string | undefined;
    at?: `start` | `center` | `end`;
    /** `accent` for the one line the reader is to find (what is new since they looked). */
    tone?: `line` | `accent`;
}>();
</script>

<template>
    <div class="flex items-center gap-3 text-2xs" :class="tone === `accent` ? `font-semibold text-link` : `text-subtle`">
        <span v-if="at !== `start`" class="h-px flex-1" :class="tone === `accent` ? `bg-primary-500/40` : `bg-line`" aria-hidden="true" />
        <slot>{{ word }}</slot>
        <span v-if="at !== `end`" class="h-px flex-1" :class="tone === `accent` ? `bg-primary-500/40` : `bg-line`" aria-hidden="true" />
    </div>
</template>
