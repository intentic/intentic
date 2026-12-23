<script setup lang="ts">
import { Meter } from "@intentic/ui";
import { computed } from "vue";
import ProgressMeter from "../../../components/progress/ProgressMeter.vue";
import type { Progress } from "../../../components/progress/progress";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { RESTART_PATIENCE_MS, restartExpected } from "../../../models/sandbox/live/sandboxRestart";
import { USUAL_RESTART_MS } from "./connectionNotice";
import { useDiagnosisNotice, useVisibleOutage } from "./useVisibleOutage";
import { useOutageDetails } from "../diagnosis/useOutageDetails";
import { useSandboxWait } from "./wait/sandboxWait";

// The outage card's body in the notification lane while the outage is still a wait, over a workspace that stays on
// screen. A wake is a bar and nothing else until it is late (wait/waitReading.ts, the gate's own reading); any other wait
// says how long it has run and how long it usually takes. A restart this browser asked for speaks first, as its card does
// (shell/notifications/sandboxOutage.ts `restartCard`), and the diagnosis after it.

const { active } = useSandbox();
const outage = useVisibleOutage();
const notice = useDiagnosisNotice(outage);
const details = useOutageDetails(outage);

const restarting = computed(() => restartExpected(active.value?.id) !== undefined && outage.elapsed.value < RESTART_PATIENCE_MS);

const wait = computed<Progress | undefined>(() => {
    if (restarting.value) {
        return { elapsedMs: outage.elapsed.value, expectedMs: USUAL_RESTART_MS, giveUpMs: RESTART_PATIENCE_MS };
    }
    return notice.value?.waiting === true ? notice.value.wait : undefined;
});

const reading = useSandboxWait(() => notice.value);
const waking = computed(() => (restarting.value || reading.value?.waking !== true ? undefined : reading.value));

// A restart the reader asked for has nothing to diagnose while it is on time: the probes only say the sandbox is quiet,
// which the card already does. Past the patience window the diagnosis takes over, with its details.
const shownDetails = computed(() => (restarting.value ? [] : details.value));
</script>

<template>
    <div v-if="waking" class="flex flex-col gap-1.5">
        <Meter :value="waking.share" :label="waking.title" :valuetext="waking.line" />
        <p v-if="waking.late" class="text-2xs text-muted">{{ waking.line }}</p>
    </div>
    <ProgressMeter v-else-if="wait" :progress="wait" :details="shownDetails" compact />
</template>
