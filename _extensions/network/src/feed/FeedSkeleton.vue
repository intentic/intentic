<!-- Rows still to come, in the shape they will have (a face in the faces' column, one line of who and when beside it, then
     the body's lines under that line), divided as the feed is, so nothing jumps when they land. -->
<script setup lang="ts">
const { cards = 4 } = defineProps<{ cards?: number }>();
</script>

<template>
    <div class="flex flex-col divide-y divide-line" aria-hidden="true">
        <div v-for="index in cards" :key="index" class="flex gap-3 px-4 py-3">
            <span class="skeleton size-10 shrink-0 rounded-full"></span>
            <div class="flex min-w-0 flex-1 flex-col gap-2.5 pt-1">
                <span class="skeleton h-3 w-2/5 rounded-sm"></span>
                <span class="skeleton h-3 w-full rounded-sm"></span>
                <span class="skeleton h-3 w-3/4 rounded-sm"></span>
            </div>
        </div>
    </div>
</template>
