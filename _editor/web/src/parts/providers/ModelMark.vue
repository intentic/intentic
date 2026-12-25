<!-- A model with no room for its name: its provider's mark, and beside it the model's tier as three dots, all lit for the
     frontier (Opus), two for the everyday model (Sonnet), one for the cheap end (Haiku), the ink fading with them. Dots and
     not bars, since bars beside a model are the effort it runs at (RunFacts). No dots where the id says no tier. The name is
     the hover's and the screen reader's. -->
<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { computed } from "vue";
import { type ModelTier, modelTierOf } from "../../models/providers/modelTier";
import ProviderLogo from "./ProviderLogo.vue";

const { provider, model } = defineProps<{ provider: AgentProvider; model: string | undefined; label: string }>();

const INK: Readonly<Record<ModelTier, string>> = { 3: `text-content`, 2: `text-muted`, 1: `text-subtle` };
const tier = computed(() => modelTierOf(provider, model));
</script>

<template>
    <span class="inline-flex items-center gap-0.75" :class="INK[tier ?? 2]" role="img" :aria-label="label" v-tooltip.top="label" :data-model-tier="tier">
        <ProviderLogo :provider="provider" class="shrink-0" />
        <span v-if="tier !== undefined" class="flex flex-col gap-px" aria-hidden="true">
            <span v-for="dot in 3" :key="dot" class="size-0.75 rounded-full" :class="4 - dot <= tier ? 'bg-current' : 'bg-content/20'"></span>
        </span>
    </span>
</template>
