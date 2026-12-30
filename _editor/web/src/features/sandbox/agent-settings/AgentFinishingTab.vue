<!-- Agent ▸ Finishing: delivery, and last the recovery path for a turn that broke instead. (2026-11-26) Whether main's failing CI gets a fix agent is the Pipelines extension's own setting, on its page. A chunk of its own, drawn under Agent's tabs (SandboxAgent.vue). -->
<script setup lang="ts">
import AgentChangelog from "./behaviour/AgentChangelog.vue";
import AgentClock from "./behaviour/AgentClock.vue";
import AgentFindings from "./behaviour/AgentFindings.vue";
import AgentFinishedWork from "./behaviour/AgentFinishedWork.vue";
import AgentProceed from "./behaviour/AgentProceed.vue";
import AgentRecovery from "./behaviour/AgentRecovery.vue";
import AgentWhenAway from "./behaviour/AgentWhenAway.vue";
import AgentCommitAuthor from "./commits/AgentCommitAuthor.vue";
</script>

<template>
    <!-- How long a finished agent stays and an idle one keeps its files are Privacy & safety ▸ Keeping's periods. -->
    <AgentFinishedWork />
    <!-- After the work that is committed, whose name those commits carry. -->
    <AgentCommitAuthor />
    <AgentChangelog />
    <AgentRecovery />
    <!-- Beside the automation failure limit above (in its Advanced view), which is the other setting that only matters once
         something runs on a clock rather than because somebody pressed send. -->
    <AgentClock />
    <!-- What runs on that clock by itself: agents on what was found through the day. -->
    <AgentFindings />
    <!-- What a question an agent asks gets while the owner is away. -->
    <AgentWhenAway />
    <!-- And while they are here: whether an agent stops for a go-ahead at all. -->
    <AgentProceed />
</template>
