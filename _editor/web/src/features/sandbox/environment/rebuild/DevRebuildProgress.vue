<script setup lang="ts">
import { type ActionItem, Button, Code, commandLang, ConfirmDialog, Notice, type NoticeModel, Picker, type PickerOption } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { computed, ref, watch } from "vue";
import StagedProgress from "../../../../components/progress/StagedProgress.vue";
import type { Progress } from "../../../../components/progress/progress";
import type { ProgressStatus } from "../../../../components/progress/stagedSteps";
import { type DevRebuildStage, reweigh } from "./devRebuildStages";
import type { TimedStep } from "./rebuildHistory";
import type { SwapPolicy as RestartTiming } from "./devRebuildRun";
import { type DevRebuildRun, outOfContact, rebuildRunning } from "./useDevRebuild";
import { useT } from "@intentic/ui/i18n";
import { environmentBuildFix } from "./buildFix";
import FixWithAgent from "../../../../parts/fleet/FixWithAgent.vue";

// A REBUILD DRAWN AS THE THREE THINGS IT DOES (<StagedProgress>, which a device's update shares), with what only a
// rebuild has to say beside it. Laid out by the questions a reader brings to it, in the order they bring them: is it
// working (the steps), how long (the header's time left, from the last run's own lengths), what it will cost me (the
// restart, and who is mid-turn when it lands), and can I change my mind (when it restarts, and Cancel). Then how it
// ended, and where its ending is written once this page can no longer read it. The log opens itself on a failure.
//
// THE HEAD LINE CARRIES THE STATE, NOT A SENTENCE PER STATE UNDER THE BAR (2026-12-15). "Rebuilt from your checkout in
// 2m 3s. You're running the new image.", "Cancelled before the restart…", "The new image is ready. Your sandbox keeps
// running as it is until you restart it." and "Your sandbox is restarting on the new image. This page reconnects on its
// own." each repeated the heading or the steps above them. The heading says where the run is, the steps say how far it
// got, and the head line holds the one thing to do (Restart now, Fix with agent) or the one choice (when it restarts).

export type SwapPolicy = RestartTiming;

const t = useT();

const props = defineProps<{
    run: DevRebuildRun;
    /** Seconds this run has been going; undefined for one adopted mid-flight, whose start nothing here saw. */
    elapsed: number | undefined;
    /** Where the machine wrote the whole thing, for a reader whose rebuild never came back. */
    logPath: string;
    /** The sandbox's name as `ic` knows it on that machine, for the lines that read the outcome there. */
    slug: string;
    /** The three steps, sized and timed by the last run this browser watched (rebuildHistory.ts). */
    steps: readonly TimedStep[];
    /** Turbo's task count last time, for "23 of ~48" before this compile has said its own total. */
    pastTasks: number | undefined;
    /** When the restart happens; undefined where the machine has no swap gate to hold it at (an older daemon). */
    policy: SwapPolicy | undefined;
    /** A change of policy or a release on its way to the machine. */
    policyBusy: boolean;
    /** The machine's or the sandbox's sentence when one was refused. */
    policyTrouble: string | undefined;
    /** Who an idle-wait is waiting on, by the names the board shows. */
    waitingOn: readonly string[];
    /** Agents mid-turn right now, which the restart would cut. */
    midTurn: number;
    /** Whether a cut turn resumes by itself after a restart. */
    autoResume: boolean;
    /** A cancel on its way to the machine, and its refusal. */
    cancelling: boolean;
    cancelTrouble: string | undefined;
}>();

const emit = defineEmits<{ dismiss: []; "update:policy": [policy: SwapPolicy]; restartNow: []; cancel: [] }>();

const live = computed(() => rebuildRunning(props.run.phase));
const now = useNow(() => live.value);

// The restart step gone unheard-from past the patience a swap gets. From here the card stops promising a reconnect it
// cannot see coming and says where the ending is written instead, while the follow keeps asking underneath.
const unheard = computed(() => outOfContact(props.run, now.value));

// A gate holding, the build done: the image step is finished and the restart is reached but not begun, held on the
// owner or an idle fleet. Its clock stops where the hold began, since what runs on from there is the owner's time.
const waiting = computed(() => live.value && props.run.waiting);

// The status the steps are drawn in: not known to be going nor known to have stopped is the step this page lost sight
// of; where it got to and stopped is not finished, and not still going either.
const status = computed<ProgressStatus>(() => {
    if (props.run.phase === `done`) {
        return `done`;
    }
    if (unheard.value) {
        return `unheard`;
    }
    if (waiting.value) {
        return `held`;
    }
    return live.value ? `running` : `stopped`;
});

// A finished rebuild finished every step, whichever marker its last tail happened to end on; a held one is at the
// restart without having started it.
const stage = computed(() => (props.run.phase === `done` || waiting.value ? `swap` : props.run.stage));
const endedAt = computed(() => props.run.endedAt ?? (waiting.value ? props.run.waitingSince : undefined));

// The run's own count fills the steps; the follower keeps it in fixed shares, the bar draws it in the last run's.
const weightOf = (key: DevRebuildStage): number => props.steps.find((step) => step.key === key)?.weight ?? 0;
const weights = computed(() => ({ compile: weightOf(`compile`), image: weightOf(`image`), swap: weightOf(`swap`) }));
const progress = computed<Progress>(() => ({
    elapsedMs: props.elapsed === undefined ? undefined : props.elapsed * 1000,
    measured: reweigh(props.run.fraction, props.run.stage, weights.value),
}));

// What the step is on this second, in the tool's own words — the package turbo is compiling, with how many of its tasks
// have started; docker's layer count; the sentence ic printed. Only ever beside the running step.
const detail = computed(() => {
    const { layers, tasks, detail: said, stage: on } = props.run;
    // Held at the gate, the strip below says it all: the image's last layer count is history by now.
    if (waiting.value) {
        return ``;
    }
    if (on === `image` && layers !== undefined) {
        const layer = t(`sandbox.devRebuildProgress.layerOf`, { done: layers.done, total: layers.total });
        return quiet.value === undefined ? layer : `${layer} · ${quiet.value}`;
    }
    if (on === `compile` && tasks !== undefined && tasks.started > 0) {
        // Turbo's own total once its summary says it; until then the last run's, marked as the approximation it is.
        const past = props.pastTasks;
        const count =
            tasks.total !== undefined
                ? t(`sandbox.devRebuildProgress.packagesOf`, { started: Math.min(tasks.started, tasks.total), total: tasks.total })
                : past !== undefined
                  ? t(`sandbox.devRebuildProgress.packagesOfAbout`, { started: Math.min(tasks.started, past), total: past })
                  : t(`sandbox.devRebuildProgress.packages`, { count: tasks.started }, tasks.started);
        // The count first: on a narrow pane the line is cut from its end, and the package name is the part to lose.
        return said === undefined ? count : `${count} · ${said}`;
    }
    // A still pane is said where the step is, not as a sentence of its own across the card.
    if (quiet.value !== undefined) {
        return said === undefined ? quiet.value : `${said} · ${quiet.value}`;
    }
    // In the restart, ic's own narration when it has said something, and nothing otherwise: the heading already says
    // the sandbox is restarting.
    return on === `swap` ? (said ?? ``) : said;
});

// The run's state as the heading: the group above already says "Built from your checkout", so this says where it is.
const heading = computed(() => {
    switch (props.run.phase) {
        case `done`:
            return t(`sandbox.devRebuildProgress.headingDone`);
        case `failed`:
            return props.run.exitCode === undefined
                ? t(`sandbox.devRebuildProgress.headingFailed`)
                : t(`sandbox.devRebuildProgress.headingFailedExit`, { code: props.run.exitCode });
        case `cancelled`:
            return t(`sandbox.devRebuildProgress.headingCancelled`);
        case `lost`:
            return t(`sandbox.devRebuildProgress.headingLost`);
        default:
            if (waiting.value) {
                return props.policy === `idle` ? t(`sandbox.devRebuildProgress.headingWaitingIdle`) : t(`sandbox.devRebuildProgress.headingWaiting`);
            }
            return props.run.stage === `swap` ? t(`sandbox.devRebuildProgress.headingSwapping`) : t(`sandbox.devRebuildProgress.headingBuilding`);
    }
});

// "Rebuilding" over a group whose badge already says "rebuilding" says nothing: the heading is drawn only where it adds
// a fact (held, restarting, and how it ended), and the bar keeps it as its name.
const hideHeading = computed(() => live.value && !waiting.value && props.run.stage !== `swap`);

// The gate let the swap through, or the narration says the swap is on: from here nothing may stop the build.
const swapping = computed(() => props.run.swapping || (props.run.stage === `swap` && !props.run.waiting));
const cancellable = computed(() => live.value && !swapping.value && props.run.phase !== `starting`);
const choosing = computed(() => live.value && !swapping.value && !waiting.value && props.policy !== undefined);

const POLICY_OPTIONS = computed(
    () =>
        [
            { value: `built`, label: t(`sandbox.devRebuildProgress.policyBuilt`), icon: `bolt`, hint: t(`sandbox.devRebuildProgress.policyBuiltHint`) },
            { value: `idle`, label: t(`sandbox.devRebuildProgress.policyIdle`), icon: `users`, hint: t(`sandbox.devRebuildProgress.policyIdleHint`) },
            { value: `manual`, label: t(`sandbox.devRebuildProgress.policyManual`), icon: `pause`, hint: t(`sandbox.devRebuildProgress.policyManualHint`) },
        ] as const satisfies readonly PickerOption<SwapPolicy>[],
);
const policyModel = computed({
    get: () => props.policy,
    set: (next: SwapPolicy | undefined) => {
        if (next !== undefined && next !== props.policy) {
            emit(`update:policy`, next);
        }
    },
});

// WHAT THE RESTART COSTS, read now rather than when it lands, said in a few words beside the choice it follows from:
// under "as soon as it's built" the turns it will cut, under "once no agent is mid-turn" how many it waits on (their
// names on hover, a list nobody reads inline). "When I say" costs nothing until the owner says.
const restartCost = computed((): { label: string; tip: string; warn: boolean } | undefined => {
    if (!live.value || unheard.value || swapping.value) {
        return undefined;
    }
    if (props.policy === `idle` && props.waitingOn.length > 0) {
        const count = props.waitingOn.length;
        // The hover label clamps to a few lines, so three titles and a count of the rest rather than a cut-off list.
        const named = props.waitingOn.slice(0, 3).join(`, `);
        const tip = count > 3 ? `${named} +${count - 3}` : named;
        return { label: t(`sandbox.devRebuildProgress.waitingOnCount`, { count }, count), tip, warn: false };
    }
    if (props.policy === `built` && props.midTurn > 0 && !waiting.value) {
        const count = props.midTurn;
        return {
            label: t(`sandbox.devRebuildProgress.interruptsTurns`, { count }, count),
            tip: props.autoResume ? t(`sandbox.devRebuildProgress.turnsResume`) : t(`sandbox.devRebuildProgress.turnsLost`),
            warn: !props.autoResume,
        };
    }
    return undefined;
});

// compat(daemon<1.364.0): the swap gate (hold mark) a policy needs. No choice to offer, so the head line says the one
// thing that will happen, in the words of the choice it would have been.
const noGate = computed(() => live.value && !unheard.value && !swapping.value && props.policy === undefined);

// A build that ran and failed: the heading says so with its exit code, and its own last words, when it printed any, stand
// under the steps on one line. A run the machine never started, or one gone silent, is a notice: there is no log to read.
const failedSaid = computed(() => (props.run.phase === `failed` && props.run.exitCode !== undefined ? props.run.trouble : undefined));

const failure = computed<NoticeModel | undefined>(() => {
    if (props.run.phase === `failed` && props.run.exitCode === undefined) {
        return { tone: `warning`, title: t(`sandbox.devRebuildProgress.deviceDidntRun`), ...(props.run.trouble === undefined ? {} : { detail: props.run.trouble }) };
    }
    if (props.run.phase === `lost` && unheard.value) {
        const said = [t(`sandbox.devRebuildProgress.lostContactGaveUp`), props.run.trouble].filter((line) => line !== undefined).join(`\n`);
        return { tone: `warning`, title: t(`sandbox.devRebuildProgress.lostContact`), detail: said };
    }
    if (props.run.phase === `lost`) {
        return {
            tone: `warning`,
            title: t(`sandbox.devRebuildProgress.rebuildStoppedReportingNever`),
            detail: props.run.trouble ?? t(`sandbox.devRebuildProgress.logSilent`),
        };
    }
    return undefined;
});

// Still following, still unheard-from: the same words while the polls go on, and no log thrown open — this is not a
// failure until something says so.
const adrift = computed<NoticeModel | undefined>(() =>
    live.value && unheard.value
        ? { tone: `warning`, title: t(`sandbox.devRebuildProgress.lostContact`), detail: t(`sandbox.devRebuildProgress.lostContactRetrying`) }
        : undefined,
);
const notice = computed(() => failure.value ?? adrift.value);
// A build that ran and failed has its cause in the lines it printed; one the machine never ran, or lost, is not a step to mend.
const buildFix = computed(() =>
    props.run.phase === `failed` && props.run.exitCode !== undefined
        ? environmentBuildFix({ title: heading.value, reason: props.run.trouble, log: props.run.lines.join(`\n`), where: `on my computer (log: ${props.logPath})` })
        : undefined,
);

// WHERE THE ENDING IS, once this page cannot read it: the build's own log, which `ic` finishes with its verdict on the
// swap; the new container's log, which says why it would not come up; and `ic`'s diagnosis of both. All on the machine
// that runs the rebuild, which wrote the ending down whether or not anyone here was listening — there is no other way
// to it, since the machine agent reaches this sandbox through the same daemon. Spelled bare, as deviceFallback.ts
// spells them: ic's installer puts it on the PATH.
const outcomeCommands = computed(() => [`tail -n 40 ${props.logPath}`, `ic sandbox logs ${props.slug}`, `ic sandbox doctor ${props.slug}`].join(`\n`));

// A docker layer builds for minutes without printing anything, so a still pane is not evidence of a stuck build — but
// after a while it is worth saying which of the two this is, rather than leaving the reader to guess.
const QUIET_AFTER_S = 90;
const quiet = computed(() => {
    const seconds = props.run.quietFor ?? 0;
    return props.run.phase === `building` && !unheard.value && seconds > QUIET_AFTER_S
        ? t(`sandbox.devRebuildProgress.quietFor`, { minutes: Math.round(seconds / 60) })
        : undefined;
});

// A read that failed while the build carries on regardless: the machine's own words, not a verdict on the rebuild.
const hiccup = computed(() => (live.value ? props.run.trouble : undefined));

// "Having trouble?" is the way back to an earlier image. A build going well needs none, so it is offered once something
// is wrong, or once the run has ended and the image it built is the thing that might be.
const troubled = computed(() => !live.value || unheard.value || quiet.value !== undefined);

const showLog = ref(false);
// A failure is the one state where nobody has to ask: the lines ARE the answer, so they are already open. Immediate,
// because a card drawn onto a rebuild that failed before it mounted owes the reader the same thing.
watch(
    () => props.run.phase === `failed` || failure.value !== undefined,
    (bad) => {
        if (bad) {
            showLog.value = true;
        }
    },
    { immediate: true },
);

const confirmingCancel = ref(false);
// Cancel, as a glyph at the head line's edge beside the log's: pressed rarely, and confirmed before it does anything.
const presses = computed((): readonly ActionItem[] =>
    cancellable.value
        ? [{ id: `cancel`, label: t(`sandbox.devRebuildProgress.cancelRebuild`), icon: `stop`, danger: true, disabled: props.cancelling, run: () => (confirmingCancel.value = true) }]
        : [],
);
// Whether the head line has anything of the run's own to hold, so an empty slot does not wrap a blank line on a phone.
const controlled = computed(() => choosing.value || waiting.value || noGate.value || buildFix.value !== undefined || troubled.value);
const confirmCancel = (): void => {
    confirmingCancel.value = false;
    emit(`cancel`);
};
</script>

<template>
    <StagedProgress
        v-model:log="showLog"
        :heading="heading"
        :hide-heading="hideHeading"
        :progress="progress"
        :steps="steps"
        :stage="stage"
        :stage-at="run.stageAt"
        :ended-at="endedAt"
        :status="status"
        :live="live && !waiting"
        :detail="detail"
        :lines="run.lines"
        :empty-log="t(`sandbox.devRebuildProgress.waitingFirstLineDevice`)"
        :show-log-label="t(`sandbox.devRebuildProgress.showLog`)"
        :hide-log-label="t(`sandbox.devRebuildProgress.hideLog`)"
        :hide-dismiss="live"
        :actions="presses"
        @dismiss="$emit(`dismiss`)"
    >
        <template v-if="controlled" #controls>
            <!-- When the restart lands, decided where it is read and changeable until the build gets there. -->
            <template v-if="choosing">
                <span class="text-2xs text-muted">{{ t(`sandbox.devRebuildProgress.restartLabel`) }}</span>
                <Picker
                    v-model="policyModel"
                    :options="POLICY_OPTIONS"
                    variant="ghost"
                    :disabled="policyBusy"
                    :aria-label="t(`sandbox.devRebuildProgress.restartLabel`)"
                    class="text-2xs"
                />
            </template>
            <span v-else-if="noGate" class="text-2xs text-muted"
                >{{ t(`sandbox.devRebuildProgress.restartLabel`) }} <span class="text-content">{{ t(`sandbox.devRebuildProgress.policyBuilt`) }}</span></span
            >
            <span
                v-if="restartCost"
                v-tooltip.top="restartCost.tip"
                class="text-2xs"
                :class="restartCost.warn ? `text-warning` : `text-subtle`"
                :aria-label="`${restartCost.label}: ${restartCost.tip}`"
                >{{ restartCost.label }}</span
            >
            <!-- Built and held: the one moment the owner is what the build waits on, so its step is the bright button. -->
            <Button v-if="waiting" :label="t(`sandbox.devRebuildProgress.restartNow`)" size="small" tier="accent" :loading="policyBusy" @click="$emit(`restartNow`)">
                <template #icon><Icon name="refresh" /></template>
            </Button>
            <!-- Boring: the card's one bright step stays the drift's Restart, which a failed rebuild leaves standing. -->
            <FixWithAgent v-if="buildFix" :fix="buildFix" />
            <slot v-if="troubled" name="trouble" />
        </template>

        <p v-if="failedSaid" class="text-2xs text-warning [overflow-wrap:anywhere]">{{ failedSaid }}</p>
        <div v-if="notice" class="flex flex-col gap-1.5">
            <Notice :of="notice" class="text-2xs" />
            <!-- Under the notice, not inside it: the notice is the reason, these are the way to the answer. -->
            <Code
                v-if="unheard"
                :code="outcomeCommands"
                :lang="commandLang(`unix`)"
                :label="t(`sandbox.devRebuildProgress.outcomeOnMachine`)"
                :wrap="true"
            />
        </div>

        <p v-if="hiccup" class="text-2xs text-subtle">{{ t(`sandbox.devRebuildProgress.cantReadLogAt`, { hiccup }) }}</p>
        <p v-if="policyTrouble" class="text-2xs text-warning">{{ policyTrouble }}</p>
        <p v-if="cancelTrouble" class="text-2xs text-warning">{{ cancelTrouble }}</p>

        <!-- The whole thing outlives this card, so where it lives is worth keeping beside the tail it shows. -->
        <template #log-footer>
            <p class="text-2xs text-subtle">
                {{ t(`sandbox.devRebuildProgress.fullOutputIn`) }} <span class="font-mono">{{ logPath }}</span>
                {{ t(`sandbox.devRebuildProgress.onDevice`) }}
            </p>
        </template>
    </StagedProgress>

    <ConfirmDialog
        :open="confirmingCancel"
        :header="t(`sandbox.devRebuildProgress.cancelHeader`)"
        :description="t(`sandbox.devRebuildProgress.cancelBody`)"
        header-icon="times-circle"
        :confirm-label="t(`sandbox.devRebuildProgress.cancelRebuild`)"
        @cancel="confirmingCancel = false"
        @confirm="confirmCancel"
    />
</template>
