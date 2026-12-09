<script setup lang="ts">
import { Icon, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, LANE } from "../../../components/explainerAtoms";

// The (i) beside "Work your own setup starts": a gate. The five kinds of trigger the rows below name, gathered by a brace
// into one setting, whose three answers each lead somewhere: run, wait in Approvals, or never run (schemas/command-admission.ts:
// allow, hold, deny). Then the one rule that composes it with an automation's own "hold for approval": the stricter of
// the two wins, drawn as a sum whose answer is the stricter term.

const t = useT();

const TRIGGERS = computed(
    () =>
        [
            { key: `schedule`, icon: `clock`, label: t(`sandbox.guardrails.admission.explainer.schedule`) },
            { key: `event`, icon: `plug`, label: t(`sandbox.guardrails.admission.explainer.event`) },
            { key: `listener`, icon: `comments`, label: t(`sandbox.guardrails.admission.explainer.listener`) },
            { key: `workspace`, icon: `file-edit`, label: t(`sandbox.guardrails.admission.explainer.workspace`) },
            { key: `workflow`, icon: `pipelines`, label: t(`sandbox.guardrails.admission.explainer.workflow`) },
        ] as const,
);

const ANSWERS = computed(
    () =>
        [
            {
                key: `allow`,
                icon: `check`,
                ink: toneInk(`success`),
                rule: t(`sandbox.guardrails.rule.allow`),
                to: `play`,
                outcome: t(`sandbox.guardrails.admission.explainer.runs`),
            },
            {
                key: `hold`,
                icon: `pause`,
                ink: toneInk(`warning`),
                rule: t(`sandbox.guardrails.rule.hold`),
                to: `approvals`,
                outcome: t(`sandbox.guardrails.admission.explainer.waits`),
            },
            {
                key: `deny`,
                icon: `times`,
                ink: toneInk(`danger`),
                rule: t(`sandbox.guardrails.rule.deny`),
                to: `stop`,
                outcome: t(`sandbox.guardrails.admission.explainer.never`),
            },
        ] as const,
);

const TRIGGER = `flex min-w-0 items-center gap-1 rounded-sm border border-line bg-card px-1 py-0.5 text-[0.625rem] leading-none text-content`;
const STRICTER = toneTint(
    `warning`,
    `strong`,
    `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-2xs text-content`,
);
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.guardrails.admission.title`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.guardrails.admission.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The triggers in a row, a brace gathering them into the gate, its three answers and where each leads. -->
                <div class="flex flex-wrap justify-center gap-1">
                    <span v-for="trigger in TRIGGERS" :key="trigger.key" :class="TRIGGER"
                        ><Icon :name="trigger.icon" class="text-subtle" />{{ trigger.label }}</span
                    >
                </div>
                <svg viewBox="0 0 300 14" preserveAspectRatio="none" class="-my-1 block h-3.5 w-full text-line-strong" aria-hidden="true">
                    <path
                        d="M8 1 Q8 7 20 7 L138 7 Q150 7 150 13 Q150 7 162 7 L280 7 Q292 7 292 1"
                        fill="none"
                        stroke="currentColor"
                        vector-effect="non-scaling-stroke"
                    />
                </svg>
                <div class="flex min-w-0 flex-col gap-1 rounded-lg border border-line bg-card p-1.5 shadow-sm">
                    <span :class="LANE">{{ t(`sandbox.guardrails.admission.explainer.thisSetting`) }}</span>
                    <div class="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-x-1.5 gap-y-1">
                        <template v-for="answer in ANSWERS" :key="answer.key">
                            <span :class="BOX"><Icon :name="answer.icon" :class="answer.ink" />{{ answer.rule }}</span>
                            <Icon name="arrow-right" :class="ARROW" />
                            <span class="flex min-w-0 items-center gap-1 text-2xs text-muted"
                                ><Icon :name="answer.to" class="shrink-0 text-subtle" /><span class="truncate">{{ answer.outcome }}</span></span
                            >
                        </template>
                    </div>
                </div>

                <!-- With an automation's own say: the stricter one is the answer. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`sandbox.guardrails.admission.explainer.stricterWins`) }}</span>
                    <div class="flex min-w-0 flex-wrap items-center gap-1.5 text-2xs text-subtle">
                        <span :class="BOX"><Icon name="sliders-h" class="text-subtle" />{{ t(`sandbox.guardrails.rule.allow`) }}</span>
                        <Icon name="plus" class="text-[0.625rem]" />
                        <span :class="BOX"><Icon name="automations" class="text-subtle" />{{ t(`sandbox.guardrails.rule.hold`) }}</span>
                        <span>=</span>
                        <span :class="STRICTER"><Icon name="pause" :class="toneInk(`warning`)" />{{ t(`sandbox.guardrails.rule.hold`) }}</span>
                    </div>
                    <div class="flex flex-wrap gap-x-3 gap-y-1 text-[0.625rem] leading-none text-subtle">
                        <span class="flex items-center gap-1"><Icon name="sliders-h" />{{ t(`sandbox.guardrails.admission.explainer.here`) }}</span>
                        <span class="flex items-center gap-1"
                            ><Icon name="automations" />{{ t(`sandbox.guardrails.admission.explainer.automation`) }}</span
                        >
                    </div>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
