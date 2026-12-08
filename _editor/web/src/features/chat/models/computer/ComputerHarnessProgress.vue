<script setup lang="ts">
import { type IconName, ui } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { formatDuration } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import ProgressBar from "primevue/progressbar";
import { computed } from "vue";
import type { ComputerHarness } from "../../../../models/providers/computer/computerHarnesses";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";
import { type HarnessStep, useHarnessAttempt, useHarnessPresses } from "./harnessAttempt";

// A CODING AGENT BEING SET UP ON THIS COMPUTER, above the composer (ComputerHarnessStrip.vue), for as long as it takes:
// a fetch of a few hundred megabytes runs for seconds or minutes, then the harness's own sign-in waits on the browser.
// So the card names the agent, how long it has been going, and the two steps as segments of one bar, the one it is on
// running without an end (the sidecar reports no bytes, so no share is claimed). On the browser step one short line says
// where to go, with the page's address and the way to stop under it on a narrow chat, never squeezed beside it. Drawn as
// StagedProgress.vue draws a long run's steps, in the kit's own progress bar.

const { harness } = defineProps<{ harness: ComputerHarness }>();
const t = useT();

const { attempt, step, working, since, pageUrl } = useHarnessAttempt(() => harness);
const { cancel } = useHarnessPresses();
const waiting = computed(() => attempt.value?.phase === `waiting`);

const now = useNow();
const elapsed = computed(() => (since.value === undefined ? undefined : formatDuration((now.value - since.value) / 1000)));

type StepState = `done` | `running` | `pending`;
const ORDER: readonly HarnessStep[] = [`install`, `signIn`];
const ICONS = { done: `check-circle`, running: `spinner`, pending: `circle` } as const satisfies Record<StepState, IconName>;
const TONES = { done: `text-success`, running: `text-accent`, pending: `text-subtle` } as const satisfies Record<StepState, string>;
const LABEL_TONES = { done: `text-muted`, running: `font-medium text-content`, pending: `text-subtle` } as const satisfies Record<StepState, string>;

const stateAt = (index: number, at: number): StepState => {
    if (index < at) {
        return `done`;
    }
    return index === at ? `running` : `pending`;
};

const steps = computed(() => {
    const at = ORDER.indexOf(step.value ?? `install`);
    return ORDER.map((key, index) => ({
        key,
        label: key === `install` ? t(`chat.computer.harness.stepInstall`) : t(`chat.computer.harness.stepSignIn`),
        state: stateAt(index, at),
    }));
});
const running = computed(() => steps.value.find((entry) => entry.state === `running`));
</script>

<template>
    <!-- Not a live region as a whole: the clock would be read out every second. The step is, below, once per step. -->
    <section class="flex flex-col gap-2.5 rounded-2xl bg-card px-4 py-3 shadow-sm" data-harness-strip data-harness-progress :data-step="step">
        <div class="flex items-center gap-2">
            <ProviderLogo :provider="harness.id" class="shrink-0 text-sm text-content" />
            <span class="min-w-0 flex-1 truncate text-xs font-medium text-content">{{ harness.label }}</span>
            <span v-if="elapsed !== undefined" class="shrink-0 font-mono text-2xs tabular-nums text-muted" data-harness-elapsed>{{ elapsed }}</span>
        </div>

        <span class="sr-only" role="status">{{ harness.label }}, {{ running?.label }}: {{ working }}</span>

        <ol class="flex gap-1.5">
            <li
                v-for="entry in steps"
                :key="entry.key"
                class="flex min-w-0 flex-1 flex-col gap-1.5"
                :aria-current="entry.state === `running` ? `step` : undefined"
                :data-step-state="entry.state"
                :data-step-key="entry.key"
            >
                <ProgressBar
                    :value="entry.state === `done` ? 100 : 0"
                    :mode="entry.state === `running` ? `indeterminate` : `determinate`"
                    :show-value="false"
                    class="h-1"
                    :aria-label="entry.label"
                />
                <span class="flex min-w-0 items-center gap-1.5 text-2xs">
                    <Icon :name="ICONS[entry.state]" :spin="entry.state === `running`" class="shrink-0" :class="TONES[entry.state]" />
                    <span class="min-w-0 truncate" :class="LABEL_TONES[entry.state]">{{ entry.label }}</span>
                </span>
            </li>
        </ol>

        <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span v-if="waiting" class="min-w-[12rem] flex-1 text-xs text-content" data-harness-browser>{{ working }}</span>
            <!-- A fetch of a few hundred megabytes: said once, so a bar that has not moved for a minute is not read as stuck. -->
            <span v-else-if="step === `install`" class="min-w-[12rem] flex-1 text-2xs text-subtle">{{ t(`chat.computer.harness.takesMinutes`) }}</span>
            <span class="flex max-w-full flex-wrap items-center gap-x-3 gap-y-1.5" :class="{ 'ml-auto': !waiting && step !== `install` }">
                <a v-if="pageUrl !== undefined" :href="pageUrl" target="_blank" rel="noopener noreferrer" :class="ui.textButton({ size: `xs` }, `font-semibold`)">
                    {{ t(`chat.computer.harness.openPage`) }}
                </a>
                <button type="button" :class="ui.textButton({ tone: `subtle`, size: `xs` })" data-harness-cancel @click="cancel(harness.id)">
                    {{ t(`ui.action.cancel`) }}
                </button>
            </span>
        </div>
    </section>
</template>
