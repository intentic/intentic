<!-- Agent ▸ Tools: simplest and most-met first, deepest last: how it answers you (pages, voice), what it can find
     (documents, then code), what a turn costs (command output, then what every request carries), how its edits are
     checked, how far it may delegate, and last where the heaviest of it runs, which only matters once a machine has a
     runner. Each section with tuning behind its switches has a Simple | Advanced pair of its own (detailLevel.ts), and
     each that takes explaining has an (i) that draws how it works. A chunk of its own, drawn under Agent's tabs
     (SandboxAgent.vue). -->
<script setup lang="ts">
import AgentChatPages from "./behaviour/AgentChatPages.vue";
import AgentCodeSearch from "./behaviour/AgentCodeSearch.vue";
import AgentCommandOutput from "./behaviour/AgentCommandOutput.vue";
import AgentDocumentSearch from "./behaviour/AgentDocumentSearch.vue";
import AgentRepoChecks from "./behaviour/AgentRepoChecks.vue";
import AgentSubagents from "./behaviour/AgentSubagents.vue";
import AgentToolLoading from "./behaviour/AgentToolLoading.vue";
import AgentVoice from "./behaviour/AgentVoice.vue";
import AgentOffload from "./behaviour/offload/AgentOffload.vue";
</script>

<template>
    <AgentChatPages />
    <AgentVoice />
    <AgentDocumentSearch />
    <AgentCodeSearch />
    <AgentCommandOutput />
    <AgentToolLoading />
    <AgentRepoChecks />
    <AgentSubagents />
    <AgentOffload />
</template>
