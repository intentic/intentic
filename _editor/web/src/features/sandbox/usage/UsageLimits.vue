<!-- PLAN LIMITS, the second of Usage's two parts (SandboxUsage.vue): what this sandbox's awake time costs, then every
     plan's room, both right now and account-wide, so no date or provider pick can scope them. -->
<script setup lang="ts">
import PlanLimitsPanel from "./PlanLimitsPanel.vue";
import SandboxHoursCard from "./SandboxHoursCard.vue";
</script>

<template>
    <SandboxHoursCard />
    <PlanLimitsPanel />
</template>
