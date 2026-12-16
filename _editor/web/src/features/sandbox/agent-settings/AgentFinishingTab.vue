<!-- Agent ▸ Finishing: delivery, and last the recovery path for a turn that broke instead. (2026-11-26) Whether main's failing CI gets a fix agent is the Pipelines extension's own setting, on its page. A chunk of its own, drawn under Agent's tabs (SandboxAgent.vue). -->
<script setup lang="ts">
import AgentChangelog from "./behaviour/AgentChangelog.vue";
import AgentClock from "./behaviour/AgentClock.vue";
import AgentFinishedWork from "./behaviour/AgentFinishedWork.vue";
import AgentNightHours from "./behaviour/AgentNightHours.vue";
import AgentProceed from "./behaviour/AgentProceed.vue";
import AgentRecovery from "./behaviour/AgentRecovery.vue";
import AgentCommitAuthor from "./commits/AgentCommitAuthor.vue";
</script>

<template>
    <!-- Its archive row names Retention, the page that does delete, so nothing stands between it and the next group. -->
    <AgentFinishedWork />
    <!-- After the work that is committed, whose name those commits carry. -->
    <AgentCommitAuthor />
    <AgentChangelog />
    <AgentRecovery />
    <!-- Beside the automation failure limit above (in its Advanced view), which is the other setting that only matters once
         something runs on a clock rather than because somebody pressed send. -->
    <AgentClock />
    <!-- Under the clock its hours are read on: what a question an agent asks gets while the owner sleeps. -->
    <AgentNightHours />
    <!-- After the night: whether an agent stops for a go-ahead at all, which night hours override while they last. -->
    <AgentProceed />
</template>
