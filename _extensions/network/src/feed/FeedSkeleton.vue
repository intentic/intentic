<!-- Cards still to come, in the shape they will have (a face beside one line of who and when, then the body's lines under
     both), so nothing jumps when they land. -->
<script setup lang="ts">
const { cards = 4 } = defineProps<{ cards?: number }>();
</script>

<template>
    <div v-for="index in cards" :key="index" class="flex flex-col gap-3 rounded-2xl bg-card/50 px-4 pt-3 pb-3.5" aria-hidden="true">
        <div class="flex items-center gap-3">
            <span class="skeleton size-11 shrink-0 rounded-full"></span>
            <span class="skeleton h-3 w-2/5 rounded-sm"></span>
        </div>
        <span class="skeleton h-3 w-full rounded-sm"></span>
        <span class="skeleton h-3 w-3/4 rounded-sm"></span>
    </div>
</template>
