<!-- A model's tier as three dots beside its provider's mark: all lit for the frontier (Opus), two for the everyday model
     (Sonnet), one for the cheap end (Haiku). In the ink of the line they stand on, lit and unlit, so they read on a filled
     button as on a card. Dots and not bars, since bars beside a model are the effort it runs at (EffortRungs). -->
<script setup lang="ts">
import type { ModelTier } from "../../models/providers/modelTier";

defineProps<{ tier: ModelTier }>();
</script>

<template>
    <span class="flex shrink-0 flex-col gap-px" data-tier-dots aria-hidden="true">
        <span v-for="dot in 3" :key="dot" class="size-0.75 rounded-full bg-current" :class="4 - dot <= tier ? '' : 'opacity-35'"></span>
    </span>
</template>
