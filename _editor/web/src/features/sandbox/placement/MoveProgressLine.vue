<script setup lang="ts">
import { Icon, Meter, toneInk, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { moveBytes, movePhase, moveShare } from "../../../models/sandbox/devices/placement/moveSteps";
import type { MoveRun } from "./useSandboxMove";

// A SANDBOX'S MOVE, SAID ON THE SANDBOX ITSELF (2026-12-09): wherever its card or row is drawn (the placement board, a
// machine's page, its Overview), one line of where the move stands, the bar while a step counts bytes, and whether the
// sandbox is still running or offline right now, which is the one fact its user is waiting on. A failure stays where
// it stood, in the move's own words, until it is put away; a move that landed says nothing here, since the card is
// already in its new column.

const t = useT();

const { run } = defineProps<{ run: MoveRun }>();
const emit = defineEmits<{ dismiss: [] }>();

const progress = computed(() => run.progress);
const share = computed(() => (progress.value === undefined ? undefined : moveShare(progress.value)));
const bytes = computed(() => (progress.value === undefined ? undefined : moveBytes(progress.value)));
const phase = computed(() => (progress.value === undefined ? undefined : movePhase(progress.value, progress.value.running)));
const words = computed(() => progress.value?.words ?? t(`sandbox.placement.starting`, { to: progress.value?.to ?? `` }));
</script>

<template>
    <p v-if="run.state === `running` && progress?.away !== undefined" :class="toneInk(`info`, `flex min-w-0 items-center gap-1.5 text-xs`)" role="status">
        <Icon name="spinner" spin class="shrink-0" aria-hidden="true" />
        <span class="min-w-0 truncate">{{ t(`sandbox.placement.comingBack`, { to: progress?.to ?? `` }) }}</span>
    </p>
    <div v-else-if="run.state === `running`" class="flex min-w-0 flex-col gap-1" role="status">
        <p :class="toneInk(`info`, `flex min-w-0 items-center gap-1.5 text-xs`)">
            <Icon name="spinner" spin class="shrink-0" aria-hidden="true" />
            <span class="min-w-0 truncate">{{ words }}</span>
        </p>
        <div v-if="share !== undefined" class="flex min-w-0 items-center gap-2">
            <Meter :value="share" class="min-w-0 flex-1" :label="words" :valuetext="bytes" />
            <span v-if="bytes" class="shrink-0 text-2xs tabular-nums text-muted">{{ bytes }}</span>
        </div>
        <p v-if="progress?.step !== `moved`" class="truncate text-2xs" :class="progress?.offline ? toneInk(`warning`) : `text-muted`">
            {{ phase === undefined ? t(`sandbox.placement.toward`, { to: progress?.to ?? `` }) : t(`sandbox.placement.phaseToward`, { phase, to: progress?.to ?? `` }) }}
        </p>
    </div>
    <div v-else-if="run.state === `failed`" class="flex min-w-0 flex-col gap-0.5" role="alert">
        <p class="flex min-w-0 items-start gap-1.5 text-xs text-content">
            <span class="inline-flex h-4 shrink-0 items-center"><Icon name="exclamation-triangle" :class="toneInk(`danger`, `text-2xs`)" aria-hidden="true" /></span>
            <span class="min-w-0 break-words">{{ run.failure?.title }}</span>
        </p>
        <p v-if="run.failure?.detail" class="break-words text-xs text-muted">{{ run.failure.detail }}</p>
        <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true })" @click="emit(`dismiss`)">{{ t(`sandbox.placement.dismiss`) }}</button>
    </div>
</template>
