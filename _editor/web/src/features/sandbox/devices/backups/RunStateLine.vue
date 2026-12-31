<script setup lang="ts">
import { Icon, Meter, toneInk } from "@intentic/ui";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { phaseWords, runShare, type SandboxRunState } from "../../../../models/sandbox/devices/backups/deviceBackups";

// ONE SANDBOX'S PART IN A BACKUP OR A RESTORE, under its row (or its line in a restore): its step, restic's bar while it
// backs up, and how it ended. Nothing while it waits its turn in a run still going, so a row does not say "waiting" eight
// times over; `waiting` asks for that word where the list is the run's own (a restore's).

const t = useT();

const { state, running, waiting = false } = defineProps<{
    state: SandboxRunState;
    /** The run is still going: a sandbox with no step yet waits its turn rather than having been passed over. */
    running: boolean;
    waiting?: boolean;
}>();

const share = computed(() => runShare(state));
const bytes = computed(() =>
    state.bytesDone === undefined || state.bytesTotal === undefined
        ? undefined
        : t(`sandbox.placement.ofBytes`, { done: formatBinaryBytes(state.bytesDone), total: formatBinaryBytes(state.bytesTotal) }),
);
const words = computed(() => (state.phase === undefined ? undefined : phaseWords(state.phase)));
</script>

<template>
    <p v-if="state.result === `done` && state.into" class="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs text-muted" role="status">
        {{ t(`sandbox.deviceBackups.state.into`) }}<span class="min-w-0 break-all font-mono text-content">{{ state.into }}</span>
    </p>
    <p v-else-if="state.result === `done`" :class="toneInk(`success`, `flex min-w-0 items-center gap-1.5 text-xs`)" role="status">
        <Icon name="check-circle" class="shrink-0" aria-hidden="true" />{{ t(`sandbox.deviceBackups.state.done`) }}
    </p>
    <p v-else-if="state.result === `failed` || state.result === `skipped`" class="flex min-w-0 items-start gap-1.5 text-xs text-content" role="alert">
        <span class="inline-flex h-4 shrink-0 items-center">
            <Icon name="exclamation-triangle" :class="toneInk(state.result === `failed` ? `danger` : `warning`, `text-2xs`)" aria-hidden="true" />
        </span>
        <span class="min-w-0 break-words">{{
            state.result === `failed`
                ? t(`sandbox.deviceBackups.state.failed`, { why: state.reason ?? `` })
                : t(`sandbox.deviceBackups.state.skipped`, { why: state.reason ?? `` })
        }}</span>
    </p>
    <div v-else-if="running && words" class="flex min-w-0 flex-col gap-1" role="status">
        <p :class="toneInk(`info`, `flex min-w-0 items-center gap-1.5 text-xs`)">
            <Icon name="spinner" spin class="shrink-0" aria-hidden="true" />
            <span class="min-w-0 truncate">{{ words }}</span>
        </p>
        <div v-if="share !== undefined" class="flex min-w-0 items-center gap-2">
            <Meter :value="share" class="min-w-0 flex-1" :label="words" :valuetext="bytes" />
            <span v-if="bytes" class="shrink-0 text-2xs tabular-nums text-muted">{{ bytes }}</span>
        </div>
    </div>
    <p v-else-if="running && waiting" class="text-xs text-subtle">{{ t(`sandbox.deviceBackups.state.waiting`) }}</p>
</template>
