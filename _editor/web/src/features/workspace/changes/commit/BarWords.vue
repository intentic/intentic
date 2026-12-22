<script setup lang="ts">
// Words on the press bar that are context for the press beside them, which already says the state: they take the room the
// presses leave, cut short with the whole on the hover, and nothing at all once that room is too narrow to read ("Com…"
// said nothing). They never push the presses onto a row of their own, which moved Commit out from under the pointer.
const { words, tip = undefined } = defineProps<{ words: string; tip?: string | undefined }>();
</script>

<template>
    <span class="@container/words min-w-0 flex-1 text-2xs text-muted">
        <span v-if="tip !== undefined" class="hidden truncate whitespace-nowrap @min-[9rem]/words:block" v-tooltip.right="tip">{{ words }}</span>
        <span v-else class="hidden truncate whitespace-nowrap @min-[9rem]/words:block" v-tooltip.right.overflow="words">{{ words }}</span>
    </span>
</template>
