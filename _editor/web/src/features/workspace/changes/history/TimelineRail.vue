<!-- The line through a day's entries, drawn up to each one's node and on from under it, so it shows on whatever the panel sits
     on. It starts at the day's first and ends at its last: a day with one entry has none. -->
<script setup lang="ts">
const { first, last, node, middle = false } = defineProps<{
    first: boolean;
    last: boolean;
    /** What it stops short of. */
    node: `disc` | `dot`;
    /** The node sits halfway down an entry of one line, rather than level with a row's first. */
    middle?: boolean;
}>();
</script>

<template>
    <span class="rail pointer-events-none absolute inset-y-0 left-5.5 w-px -translate-x-1/2" :data-node="node" :data-middle="middle || undefined" aria-hidden="true">
        <span v-if="!first" class="rail-above absolute top-0 w-px bg-line"></span>
        <span v-if="!last" class="rail-below absolute bottom-0 w-px bg-line"></span>
    </span>
</template>

<style scoped>
/* The node's middle, and how far from it the line stops: the disc's half and a little air, or the dot's. */
.rail {
    --at: 0.75rem;
    --clear: 0.4375rem;
}
.rail[data-node="disc"] {
    --at: 0.875rem;
    --clear: 0.75rem;
}
.rail[data-middle] {
    --at: 50%;
}
.rail-above {
    height: calc(var(--at) - var(--clear));
}
.rail-below {
    top: calc(var(--at) + var(--clear));
}
</style>
