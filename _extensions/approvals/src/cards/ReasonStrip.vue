<!-- Why an item stands still, in the run's own words: the first thing read on its card, since it decides what to do next. -->
<script setup lang="ts">
import { Icon, type IconName, toneFill, toneInk } from "@intentic/extension-ui";

const { tone } = defineProps<{ /** `danger`: it broke. `warning`: it stopped for the reader. `success`: what broke it has been put right. */ tone: `danger` | `warning` | `success` }>();

const ICONS = { danger: `exclamation-triangle`, warning: `exclamation-circle`, success: `check-circle` } as const satisfies Record<string, IconName>;
</script>

<template>
    <div class="flex items-baseline gap-2.5 rounded-lg px-3 py-2.5 text-sm" :class="toneFill(tone)">
        <Icon :name="ICONS[tone]" class="shrink-0" :class="toneInk(tone)" aria-hidden="true" />
        <p class="min-w-0 flex-1 whitespace-pre-line text-content wrap-anywhere"><slot /></p>
    </div>
</template>
