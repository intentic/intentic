<!-- A run's jobs as a phone reads them: down the page in the order they ran, under their stage where it has a name of its own.
The graph (PipelineDagGraph.vue) runs sideways, and fitted to a phone's width its names are too small to read. -->
<script setup lang="ts">
import JobLine from "./JobLine.vue";
import { type PipelineStage, stageLabel } from "./pipelineDag";

const { stages, recurring } = defineProps<{ stages: readonly PipelineStage[]; recurring: ReadonlyMap<string, number> }>();

// An unnamed stage of one job would be headed by that job's own name.
const headed = (stage: PipelineStage): boolean => stage.name !== undefined || stage.jobs.length > 1;
</script>

<template>
    <div class="flex flex-col gap-2">
        <section v-for="(stage, index) in stages" :key="index" :aria-label="stageLabel(stage, index)">
            <h4 v-if="headed(stage)" class="text-2xs font-medium text-muted">{{ stageLabel(stage, index) }}</h4>
            <div class="flex flex-col divide-y divide-line-subtle">
                <JobLine v-for="job in stage.jobs" :key="job.name" :job="job" :streak="recurring.get(job.name)" tall />
            </div>
        </section>
    </div>
</template>
