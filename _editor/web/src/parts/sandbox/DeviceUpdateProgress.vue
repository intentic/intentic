<script setup lang="ts">
import { formatElapsed } from "@intentic/ui";
import { computed, ref, watch } from "vue";
import StagedProgress from "../../components/progress/StagedProgress.vue";
import type { ProgressStatus } from "../../components/progress/stagedSteps";
import { useProgress } from "../../components/progress/useProgress";
import { type DeviceUpdateRun, stagedSteps, type StagedVerb, updateDetail } from "../../models/sandbox/devices/work/deviceUpdateStages";
import { useT } from "@intentic/ui/i18n";

// AN UPDATE, A REBUILD OR A ROLLBACK, drawn as the steps `ic` takes rather than as the wall of docker and `intentic:`
// lines it prints: the same card the checkout rebuild draws (<StagedProgress>). One picture of it wherever it was pressed:
// a row of the Devices page, the Environment card, the update card, a need's card in the chat (HostRecreate.vue). The lines
// are one press away, and open by themselves when the run fails, where they are the answer. Why it was refused is its
// caller's to say, so this card says nothing about why.

const t = useT();

const props = defineProps<{
    run: DeviceUpdateRun;
    /** The sandbox's name, as its row titles it. */
    name: string;
    /** The machine it runs on, which is where the run carries on with nobody watching. */
    machine: string;
    /** The sandbox serving this page: its restart takes the page's own connection with it. */
    self: boolean;
    /** The machine's last word, for a run that ended before it needed to restart anything. */
    outcome: string | undefined;
    /** Said in place of "Updating <name>" where the row is something else first (a runner). */
    heading?: string | undefined;
}>();

defineEmits<{ dismiss: [] }>();

const live = computed(() => props.run.phase === `running`);
const steps = computed(() => stagedSteps(props.run.verb));
const lastStep = computed(() => steps.value.at(-1)?.key);

const DOING = { update: `updating`, rebuild: `rebuilding`, rollback: `rollingBack` } as const satisfies Record<StagedVerb, string>;
const DONE_IN = { update: `updatedIn`, rebuild: `rebuiltIn`, rollback: `rolledBackIn` } as const satisfies Record<StagedVerb, string>;

const STATUS = {
    running: `running`,
    done: `done`,
    failed: `stopped`,
    // The swap is under way out of this page's sight: not known done, and not known stuck either.
    severed: `unheard`,
} as const satisfies Record<DeviceUpdateRun[`phase`], ProgressStatus>;

// The run's own count fills the bar; the clock stops where the run ended.
const progress = useProgress(
    () => props.run.startedAt,
    () => ({ endedAt: props.run.endedAt, measured: props.run.fraction }),
);
const elapsed = computed(() => Math.round((progress.value?.elapsedMs ?? 0) / 1000));
const heading = computed(() => {
    if (props.heading !== undefined) {
        return props.heading;
    }
    return t(`sandbox.deviceUpdateProgress.${DOING[props.run.verb]}`, { name: props.name });
});

// What the running step is on this second, while it counts something: the layers in, or what is being built. The other two
// are over in seconds, their columns are too narrow for a sentence of ic's, and what they cost is the line under the steps.
const detail = computed(() => (props.run.stage === `download` ? (updateDetail(props.run) ?? ``) : ``));

// The one sentence about what the run costs right now, which flips at the swap: up to it the sandbox works as before.
const cost = computed(() => {
    if (!live.value) {
        return undefined;
    }
    if (props.run.stage === `swap`) {
        return props.self ? t(`sandbox.deviceUpdateProgress.restartingSelf`) : t(`sandbox.deviceUpdateProgress.restarting`, { name: props.name });
    }
    return t(`sandbox.deviceUpdateProgress.keepsWorking`, { name: props.name, machine: props.machine });
});

// How it ended, said once. A run that reached the swap and came back is timed; one that stopped short of it (already
// on the newest image) or lost sight of it (the page's own sandbox) has the machine's sentence to say instead.
const ended = computed(() => {
    if (props.run.phase === `done` && props.run.stage === lastStep.value) {
        const at = formatElapsed(elapsed.value);
        return {
            icon: `check-circle` as const,
            tone: `text-success`,
            text: t(`sandbox.deviceUpdateProgress.${DONE_IN[props.run.verb]}`, { elapsed: at }),
        };
    }
    if ((props.run.phase === `done` || props.run.phase === `severed`) && props.outcome !== undefined) {
        return {
            icon: props.run.phase === `done` ? (`check-circle` as const) : (`info-circle` as const),
            tone: props.run.phase === `done` ? `text-success` : `text-info`,
            text: props.outcome,
        };
    }
    return undefined;
});

const showLog = ref(false);
watch(
    () => props.run.phase,
    (phase) => {
        if (phase === `failed`) {
            showLog.value = true;
        }
    },
    { immediate: true },
);
</script>

<template>
    <StagedProgress
        v-model:log="showLog"
        :heading="heading"
        :progress="progress ?? { elapsedMs: undefined, measured: run.fraction }"
        :steps="steps"
        :stage="run.stage"
        :stage-at="run.stageAt"
        :ended-at="run.endedAt"
        :status="STATUS[run.phase]"
        :live="live"
        :detail="detail"
        :lines="run.lines"
        :empty-log="t(`sandbox.devicePage.startingOnDevice`)"
        :show-log-label="t(`sandbox.deviceUpdateProgress.showLog`)"
        :hide-log-label="t(`sandbox.deviceUpdateProgress.hideLog`)"
        :log-note="t(`sandbox.deviceUpdateProgress.outputOn`, { machine })"
        @dismiss="$emit(`dismiss`)"
    >
        <p v-if="cost" class="text-2xs text-muted">{{ cost }}</p>
        <p v-else-if="ended" class="flex items-center gap-2 text-2xs text-muted">
            <Icon :name="ended.icon" class="shrink-0" :class="ended.tone" />
            <span class="whitespace-pre-line">{{ ended.text }}</span>
        </p>
        <!-- The way past a stopped run, where the caller has one (a runner's Try again). -->
        <template v-if="$slots[`controls`]" #controls><slot name="controls" /></template>
    </StagedProgress>
</template>
