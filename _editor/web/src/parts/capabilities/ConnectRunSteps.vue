<!-- A connection being made, as the steps it takes (models/capabilities/connectRun.ts): asked of its service, then set up in
     the sandbox. Drawn where the button that started it stood, so the answer comes back where the reader pressed. -->
<script setup lang="ts">
import { type IconName, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { elapsedWords, type Progress } from "../../components/progress/progress";
import { type ConnectRun, type ConnectStep, type ConnectStepState, connectSteps } from "../../models/capabilities/connect/connectRun";
import { useTerminalPanel } from "../../models/terminal/useTerminalPanel";

const t = useT();

const { run, meter } = defineProps<{
    run: ConnectRun;
    /** How long it has run, said once it has outlasted a moment. */
    meter?: Progress | undefined;
}>();

const steps = computed(() => connectSteps(run));
const elapsed = computed(() => elapsedWords(meter));

const GLYPHS: Readonly<Record<ConnectStepState, { readonly icon: IconName; readonly ink: string; readonly words: string }>> = {
    todo: { icon: `circle`, ink: `text-subtle`, words: `text-subtle` },
    now: { icon: `spinner`, ink: `text-info`, words: `text-content` },
    done: { icon: `check-circle`, ink: `text-success`, words: `text-muted` },
};

const checkWords = (state: ConnectStepState): string => {
    if (state !== `done`) {
        return t(`capabilities.connectSteps.checking`, { service: run.service });
    }
    return run.who === undefined
        ? t(`capabilities.connectSteps.accepted`, { service: run.service })
        : t(`capabilities.connectSteps.acceptedAs`, { service: run.service, who: run.who });
};
const applyWords = (state: ConnectStepState): string => {
    if (state === `todo`) {
        return run.adding ? t(`capabilities.connectSteps.setUpHere`) : t(`capabilities.form.saveChanges`);
    }
    return run.adding ? t(`capabilities.connectSteps.settingUp`) : t(`capabilities.connectSteps.saving`);
};
const words = ({ key, state }: ConnectStep): string => (key === `check` ? checkWords(state) : applyWords(state));

// The setup's commands run in a terminal of their own; opened by the reader, never over what they are looking at.
const showCommands = (session: string): void => useTerminalPanel().openFocused(session, { title: run.id });
</script>

<template>
    <div class="flex flex-wrap items-end justify-between gap-x-4 gap-y-1.5" data-connect-steps>
        <ol class="flex min-w-0 flex-col gap-1.5 text-xs" aria-live="polite">
            <li v-for="step in steps" :key="step.key" class="flex items-center gap-2">
                <Icon :name="GLYPHS[step.state].icon" :spin="step.state === `now`" class="size-3 shrink-0" :class="GLYPHS[step.state].ink" aria-hidden="true" />
                <span class="min-w-0" :class="GLYPHS[step.state].words">{{ words(step) }}</span>
                <span v-if="step.state === `now` && elapsed" class="shrink-0 text-2xs tabular-nums text-subtle" aria-live="off">{{ elapsed }}</span>
            </li>
        </ol>
        <button v-if="run.session" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` })" @click="showCommands(run.session)">
            <Icon name="terminal" class="text-2xs" /> {{ t(`capabilities.connectSteps.showCommands`) }}
        </button>
    </div>
</template>
