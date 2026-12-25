<script setup lang="ts">
import { Icon, Popover, StatusBadge, toneWash } from "@intentic/extension-ui";
import type { PipelineStatus } from "@intentic/sandbox-contract/schemas/ci";
import { ref } from "vue";
import JobLine from "./JobLine.vue";
import { type PipelineStage, stageLabel } from "./pipelineDag";
import { STATUS_TONE } from "../statusVisual";
import { t } from "../i18n.js";

/* The mini pipeline graph that sits in a run row: one circle per stage, connected left→right, each coloured by the worst status inside it. */

const { stages, recurring } = defineProps<{
    stages: readonly PipelineStage[];
    // Job name → consecutive runs it has been failing. A job in here is the same breakage as last time, not a
    // new one: the difference between "triage this" and "you already know".
    recurring: ReadonlyMap<string, number>;
}>();

// Popovers are addressed by stage index: a derived GitHub wave has no name to key on, and GitLab stage
// names are only unique by convention.
const popovers = ref<Record<number, InstanceType<typeof Popover> | null>>({});
const open = ref<number | undefined>();

const toggleStage = (index: number, event: Event): void => {
    if (open.value !== undefined && open.value !== index) {
        popovers.value[open.value]?.hide();
    }
    popovers.value[index]?.toggle(event);
    open.value = open.value === index ? undefined : index;
};

// The stage circle: border + fill + glyph. A status with an outcome is washed in its tone inside a solid ring of it;
// queued is a dashed ring with nothing inside, since colour here always means an outcome and queued has none yet.
const CIRCLE: Record<PipelineStatus, string> = {
    queued: `border-dashed border-muted/60 bg-transparent text-muted`,
    success: toneWash(`success`, `border-success`),
    failed: toneWash(`danger`, `border-danger`),
    running: toneWash(`info`, `border-info`),
    canceled: `border-subtle/60 bg-subtle/10 text-subtle`,
    skipped: `border-subtle/60 bg-subtle/10 text-subtle`,
};

// Hover text: what the stage is called, how it ended, and, when it holds more than the one job its label
// already names: how many jobs are inside.
const stageTooltip = (stage: PipelineStage, index: number): string => {
    const detail = stage.jobs.length > 1 ? ` · ${t(`pipelineGraph.jobs`, { count: stage.jobs.length }, stage.jobs.length)}` : ``;
    return `${stageLabel(stage, index)}: ${STATUS_TONE[stage.status].label}${detail}`;
};
</script>

<template>
    <div class="flex items-center gap-0" @click.stop>
        <template v-for="(stage, index) in stages" :key="index">
            <!-- Connector between consecutive stages. -->
            <div v-if="index > 0" class="h-px w-3 shrink-0 bg-line"></div>

            <button
                type="button"
                class="relative flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-transform hover:scale-110"
                :class="CIRCLE[stage.status]"
                v-tooltip.top="stageTooltip(stage, index)"
                @click="toggleStage(index, $event)"
            >
                <Icon :name="STATUS_TONE[stage.status].icon" :spin="STATUS_TONE[stage.status].spin" class="text-2xs" />
            </button>

            <Popover
                :ref="
                    (el: any) => {
                        popovers[index] = el;
                    }
                "
            >
                <div class="flex w-64 flex-col gap-2 p-1">
                    <div class="flex items-center gap-2">
                        <span class="min-w-0 flex-1 truncate text-sm font-semibold text-content">{{ stageLabel(stage, index) }}</span>
                        <StatusBadge
                            :variant="STATUS_TONE[stage.status].variant"
                            :icon="STATUS_TONE[stage.status].spin ? STATUS_TONE[stage.status].icon : undefined"
                            :spin="STATUS_TONE[stage.status].spin"
                            :label="STATUS_TONE[stage.status].label"
                            class="shrink-0"
                        />
                    </div>
                    <div class="flex flex-col divide-y divide-line-subtle">
                        <JobLine v-for="job in stage.jobs" :key="job.name" :job="job" :streak="recurring.get(job.name)" />
                    </div>
                </div>
            </Popover>
        </template>
    </div>
</template>
