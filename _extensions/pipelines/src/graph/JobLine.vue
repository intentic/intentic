<!-- One job of a run: how it ended, its name leading to its log, the runs in a row it has failed, and how long it took. -->
<script setup lang="ts">
import { Icon, StatusBadge } from "@intentic/extension-ui";
import type { PipelineJob } from "@intentic/sandbox-contract/schemas/ci";
import { runDuration, STATUS_TONE } from "../statusVisual";
import { t } from "../i18n.js";

const { job, streak, tall = false } = defineProps<{
    job: PipelineJob;
    /** Consecutive runs it has been failing, when more than this one. */
    streak: number | undefined;
    /** A finger's height, for a phone's list. */
    tall?: boolean;
}>();
</script>

<template>
    <div class="flex items-center gap-2" :class="tall ? `min-h-10` : `py-1.5`">
        <Icon
            :name="STATUS_TONE[job.status].icon"
            class="shrink-0 text-xs"
            :spin="STATUS_TONE[job.status].spin"
            :class="STATUS_TONE[job.status].text"
            :aria-label="STATUS_TONE[job.status].label"
        />
        <!-- The whole point of opening a run is usually "so what did that job say?" -->
        <a
            v-if="job.webUrl"
            :href="job.webUrl"
            target="_blank"
            rel="noopener"
            class="touch-target min-w-0 flex-1 truncate text-xs hover:underline"
            :class="job.status === `failed` ? `font-medium text-danger` : `text-content hover:text-link`"
            v-tooltip.top="{ title: t(`tip.openLog`), rows: [{ label: t(`tip.job`), value: job.name }] }"
        >
            {{ job.name }}
        </a>
        <span v-else class="min-w-0 flex-1 truncate text-xs" :class="job.status === `failed` ? `font-medium text-danger` : `text-content`">
            {{ job.name }}
        </span>
        <StatusBadge
            v-if="streak"
            variant="danger"
            icon="repeat"
            size="xs"
            :label="`×${streak}`"
            class="shrink-0"
            v-tooltip.top="{ title: t(`tip.failingStreak`), tone: `danger`, rows: [{ label: t(`tip.runs`), value: streak }] }"
        />
        <span v-if="runDuration(job.durationSeconds)" class="shrink-0 text-2xs tabular-nums text-subtle">{{ runDuration(job.durationSeconds) }}</span>
    </div>
</template>
