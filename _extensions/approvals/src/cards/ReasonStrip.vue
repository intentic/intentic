<!-- Why an item stands still, in the run's own words: the first thing read on its card, since it decides what to do next. -->
<script setup lang="ts">
import { Icon, toneFill, toneInk } from "@intentic/extension-ui";

const { tone } = defineProps<{ /** `danger`: it broke. `warning`: it stopped for the reader. */ tone: `danger` | `warning` }>();
</script>

<template>
    <div class="flex items-baseline gap-2.5 rounded-lg px-3 py-2.5 text-sm" :class="toneFill(tone)">
        <Icon :name="tone === `danger` ? `exclamation-triangle` : `exclamation-circle`" class="shrink-0" :class="toneInk(tone)" aria-hidden="true" />
        <p class="min-w-0 flex-1 whitespace-pre-line text-content wrap-anywhere"><slot /></p>
    </div>
</template>
