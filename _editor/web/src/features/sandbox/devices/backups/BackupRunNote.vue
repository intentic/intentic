<script setup lang="ts">
import { Icon, Notice, toneInk, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { runCounts, stateIn } from "../../../../models/sandbox/devices/backups/deviceBackups";
import RunStateLine from "./RunStateLine.vue";
import type { BackupRunView } from "./backupRuns";

// A BACKUP ONTO A FOLDER, OR A RUN OF RESTORES, SAID ONCE AT THE HEAD OF THE SECTION (2026-12-15): where it goes, how far
// it has got, and how it ended, until put away. A backup's sandboxes say their own part on their rows; a restore's are
// not rows yet, so it lists them here with theirs.

const t = useT();

const { view, kind } = defineProps<{ view: BackupRunView; kind: `backup` | `restore` }>();
const emit = defineEmits<{ dismiss: [] }>();

const operation = computed(() => view.operation.value);
const run = computed(() => view.progress.value);
const counts = computed(() => (run.value === undefined ? undefined : runCounts(run.value)));
const running = computed(() => operation.value?.state === `running`);

const headline = computed(() => {
    const at = run.value;
    const count = counts.value;
    if (at === undefined || count === undefined) {
        return ``;
    }
    if (at.said !== undefined) {
        return at.away === true
            ? t(`sandbox.deviceBackups.back.away`, { name: at.names[at.order[0] ?? ``] ?? `` })
            : running.value
              ? at.said.going
              : count.done === count.total
                ? at.said.ended
                : t(`sandbox.deviceBackups.back.failed`, { name: at.names[at.order[0] ?? ``] ?? `` });
    }
    if (running.value) {
        return kind === `backup`
            ? t(`sandbox.deviceBackups.run.goingTo`, { folder: at.folder, at: Math.min(count.ended + 1, count.total), total: count.total })
            : t(`sandbox.deviceBackups.run.goingFrom`, { folder: at.folder, at: Math.min(count.ended + 1, count.total), total: count.total });
    }
    return kind === `backup`
        ? t(`sandbox.deviceBackups.run.endedTo`, { done: count.done, total: count.total, folder: at.folder })
        : t(`sandbox.deviceBackups.run.endedFrom`, { done: count.done, total: count.total, folder: at.folder });
});
const clean = computed(() => counts.value !== undefined && counts.value.done === counts.value.total);
</script>

<template>
    <div v-if="operation" class="flex flex-col gap-2">
        <Notice v-if="operation.state === `failed` && operation.failure" :of="operation.failure" />
        <p v-else class="flex min-w-0 items-start gap-1.5 text-sm text-content" :role="running ? `status` : undefined">
            <span class="inline-flex h-5 shrink-0 items-center">
                <Icon v-if="running" name="spinner" spin :class="toneInk(`info`, `text-xs`)" aria-hidden="true" />
                <Icon v-else-if="run?.away" name="info-circle" :class="toneInk(`info`, `text-xs`)" aria-hidden="true" />
                <Icon v-else :name="clean ? `check-circle` : `exclamation-triangle`" :class="toneInk(clean ? `success` : `warning`, `text-xs`)" aria-hidden="true" />
            </span>
            <span class="min-w-0 break-words">{{ headline }}</span>
        </p>

        <!-- One sandbox's own words name it already: only its step, or the folder its files went into. -->
        <div v-if="run?.said && !run.away" class="pl-5">
            <RunStateLine v-for="slug in run.order" :key="slug" :state="stateIn(run, slug)" :running="running" />
        </div>
        <ul v-else-if="kind === `restore` && run && !run.said" class="flex flex-col gap-1.5 pl-5">
            <li v-for="slug in run.order" :key="slug" class="flex min-w-0 flex-col gap-0.5">
                <span class="truncate text-xs font-medium text-content">{{ run.names[slug] ?? slug }}</span>
                <RunStateLine :state="stateIn(run, slug)" :running="running" waiting />
            </li>
        </ul>

        <button v-if="!running" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true })" @click="emit(`dismiss`)">
            {{ t(`sandbox.placement.dismiss`) }}
        </button>
    </div>
</template>
