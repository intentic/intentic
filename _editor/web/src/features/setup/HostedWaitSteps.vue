<script setup lang="ts">
import { Meter } from "@intentic/ui";
import { computed } from "vue";
import type { HostedWaitView } from "./hostedWait";

// A healthy wait on a machine of ours: one bar for how far it has got, one row per step, the current one spinning, and the
// note under them that carries the origin's estimate and the time waited. A failed wait says its problem instead, which is
// the caller's to draw (add/AddSandboxRun.vue offers a start-over beside it), on Home and in its dialog alike. Worn like a
// machine's steps (components/progress/StagedProgress.vue): the same marks, and a step larger as Home's page (`page`).

const { wait, page = false } = defineProps<{ wait: Pick<HostedWaitView, `steps` | `note`>; page?: boolean }>();

// Each passed step full and the one under way half, since nothing in it is counted (as newSandboxGauge.ts reads it).
const share = computed(() => {
    const done = wait.steps.filter((step) => step.state === `done`).length;
    const going = wait.steps.some((step) => step.state === `active`) ? 0.5 : 0;
    return wait.steps.length === 0 ? 0 : (done + going) / wait.steps.length;
});
const active = computed(() => wait.steps.find((step) => step.state === `active`)?.label);
</script>

<template>
    <Meter role="progressbar" size="md" :label="active ?? ``" :value="Math.max(share, 0.02)" data-hosted-bar />
    <ol class="flex flex-col gap-2">
        <li v-for="step in wait.steps" :key="step.key" class="flex items-center gap-2.5" :class="page ? `text-sm` : `text-xs`">
            <Icon
                :name="step.state === `done` ? `check-circle` : step.state === `active` ? `spinner` : `circle`"
                :spin="step.state === `active`"
                class="shrink-0"
                :class="step.state === `done` ? `text-success` : step.state === `active` ? `text-accent` : `text-subtle`"
            />
            <span :class="step.state === `active` ? `font-medium text-content` : step.state === `done` ? `text-muted` : `text-subtle`">{{ step.label }}</span>
        </li>
    </ol>
    <p class="text-muted" :class="page ? `text-sm` : `text-xs`">{{ wait.note }}</p>
</template>
