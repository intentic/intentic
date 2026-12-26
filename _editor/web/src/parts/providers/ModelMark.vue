<!-- A model with no room for its name: its provider's mark, and beside it the model's tier (TierDots). The dots alone say
     the tier: both keep the ink of the line they stand on, since a brighter mark outshone the login beside it. No dots
     where the id says no tier. The name is the hover's and the screen reader's. -->
<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { computed } from "vue";
import { modelTierOf } from "../../models/providers/modelTier";
import ProviderLogo from "./ProviderLogo.vue";
import TierDots from "./TierDots.vue";

const { provider, model } = defineProps<{ provider: AgentProvider; model: string | undefined; label: string }>();

const tier = computed(() => modelTierOf(provider, model));
</script>

<template>
    <span class="inline-flex items-center gap-0.75" role="img" :aria-label="label" v-tooltip.top="label" :data-model-tier="tier">
        <ProviderLogo :provider="provider" class="shrink-0" />
        <TierDots v-if="tier !== undefined" :tier="tier" />
    </span>
</template>
