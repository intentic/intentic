<!-- The card behind an account's status line (accountStatus.ts): what brings it back, drawn, then the provider's words. -->
<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import HintLanes from "../../../../components/hint/HintLanes.vue";
import type { AccountWhy } from "./accountStatus";
import ProviderSaid from "./ProviderSaid.vue";

defineProps<{ provider: AgentProvider; why: AccountWhy }>();
</script>

<template>
    <HintLanes :title="why.title" :lanes="why.lanes">
        <ProviderSaid v-if="why.said" :provider="provider" :words="why.said" :since="why.since" />
    </HintLanes>
</template>
