<!-- Whose login or API key pays for a turn, on a line of facts (CardFacts, a lane header's LaneUsual). A lone key falls back
     to its glyph; a login keeps its name to the last and then goes with its glyph, which alone names nobody. -->
<script setup lang="ts">
import { computed } from "vue";
import { type AccountBadge, soleApiKey } from "../../session/accountChip";
import CutFact from "./CutFact.vue";
import type { FactCuts } from "./factCuts";

const { account } = defineProps<{ account: AccountBadge; cuts: FactCuts; ink?: string }>();

// A lone key's name is among the first things to go; a login, or one key of several, is the last.
const spareKey = computed(() => account.icon === `key` && soleApiKey());
</script>

<template>
    <span v-if="spareKey" class="flex shrink-0 items-center gap-1" :class="ink" data-card-login>
        <Icon :name="account.icon" class="shrink-0 text-2xs" />
        <CutFact step="key" :cuts="cuts" class="max-w-40 truncate">{{ account.label }}</CutFact>
    </span>
    <CutFact v-else step="login" :cuts="cuts" class="flex shrink-0 items-center gap-1" :class="ink" data-card-login>
        <Icon :name="account.icon" class="shrink-0 text-2xs" /><span class="max-w-40 truncate">{{ account.label }}</span>
    </CutFact>
</template>
