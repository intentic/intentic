<!-- Cards still to come, in the shape they will have (a card: a face, a name, two lines), so nothing jumps when they land. -->
<script setup lang="ts">
const { cards = 4 } = defineProps<{ cards?: number }>();
</script>

<template>
    <div v-for="index in cards" :key="index" class="flex gap-3 rounded-xl border border-line bg-card px-4 py-3" aria-hidden="true">
        <span class="skeleton size-10 shrink-0 rounded-full"></span>
        <div class="flex min-w-0 flex-1 flex-col gap-2 pt-1">
            <span class="skeleton h-3 w-2/5 rounded-sm"></span>
            <span class="skeleton h-3 w-full rounded-sm"></span>
            <span class="skeleton h-3 w-3/4 rounded-sm"></span>
        </div>
    </div>
</template>
