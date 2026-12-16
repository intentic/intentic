<!-- Agent ▸ Instructions: ordered by widening scope: told every turn, told per job match, memory, then import from elsewhere. A chunk of its own, drawn under Agent's tabs (SandboxAgent.vue). -->
<script setup lang="ts">
import AgentInstructions from "./skills/AgentInstructions.vue";
import AgentMemory from "./memory/AgentMemory.vue";
import AgentSkills from "./skills/AgentSkills.vue";
</script>

<template>
    <AgentInstructions />
    <AgentSkills />
    <AgentMemory />
</template>
