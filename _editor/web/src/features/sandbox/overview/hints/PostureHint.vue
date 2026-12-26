<!-- THE GUARDRAILS, DRAWN: every kind of step they cover, sorted by the answer in force here, the owner's exceptions
     included. An answer few steps get names them, since those are the ones that stop an agent; one that many get shows
     their marks, the same the Guardrails page draws them with. -->
<script setup lang="ts">
import type { GuardrailPosture } from "@intentic/sandbox-contract/schemas/guardrails";
import { GUARDRAIL_RULES, GUARDRAIL_USE_CASES } from "@intentic/sandbox-contract/schemas/guardrails";
import { Icon, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { FIGURE } from "../../../../components/explainerAtoms";
import { RULE_ICONS, ruleWord, USE_CASE_ICONS, useCaseTitle } from "../../../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../../../models/sandbox/guardrails/useGuardrails";
import HintCard from "../../../../components/hint/HintCard.vue";

defineProps<{ posture: GuardrailPosture }>();

const t = useT();
const { decide, knows } = useGuardrails();

const NAMED = 4;
const TONES = { allow: `success`, queue: `warning`, ask: `warning`, never: `danger` } as const;
// Strictest first: what stops an agent is what the reader came to see, and what goes ahead is the rest.
const answers = computed(() =>
    GUARDRAIL_RULES.toReversed().map((rule) => ({ rule, steps: GUARDRAIL_USE_CASES.filter((step) => knows(step) && decide(step)?.rule === rule) })).filter(
        ({ steps }) => steps.length > 0,
    ),
);
</script>

<template>
    <HintCard :title="t(`sandbox.guardrails.posture.${posture}.line`)">
        <figure :class="FIGURE" class="gap-3">
            <div v-for="{ rule, steps } in answers" :key="rule" class="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3" :data-rule="rule">
                <span class="flex h-5 items-center gap-1.5 text-2xs font-medium text-content">
                    <Icon :name="RULE_ICONS[rule]" class="shrink-0" :class="toneInk(TONES[rule])" aria-hidden="true" />{{ ruleWord(rule) }}
                </span>
                <ul v-if="steps.length <= NAMED" class="flex min-w-0 flex-col gap-1 text-2xs text-content">
                    <li v-for="step in steps" :key="step" class="flex min-h-5 items-center gap-1.5">
                        <Icon :name="USE_CASE_ICONS[step]" class="shrink-0 text-subtle" aria-hidden="true" />{{ useCaseTitle(step) }}
                    </li>
                </ul>
                <div v-else class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-subtle">
                    <Icon v-for="step in steps" :key="step" :name="USE_CASE_ICONS[step]" class="h-5" aria-hidden="true" />
                    <span class="tabular-nums text-muted">{{ t(`sandbox.overviewHint.posture.steps`, { count: steps.length }, steps.length) }}</span>
                </div>
            </div>
        </figure>
    </HintCard>
</template>
