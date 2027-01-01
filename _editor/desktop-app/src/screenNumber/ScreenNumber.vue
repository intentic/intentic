<script setup lang="ts">
import { clearForCardShadow } from "../cardShadow";

const { number } = defineProps<{ number: number }>();

const ownShadow = clearForCardShadow();
</script>

<template>
    <div class="h-dvh text-content select-none" :class="ownShadow ? `p-6` : `bg-canvas`">
        <div class="grid h-full place-items-center text-8xl font-semibold tabular-nums" :class="ownShadow && `ui-panel bg-canvas`">{{ number }}</div>
    </div>
</template>
