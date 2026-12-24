<!-- One use case of the guardrail posture as a row: what it is, what it answers now, and whether that is the posture's
     answer or one set for it alone. The picker offers only the answers the use case takes, after "follow the posture",
     which is worded as what it gives now ("Allow · Comfort") so the closed picker always says what happens. Each pick
     saves on its own. -->
<script setup lang="ts">
import { guardrailRulesOf, type GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import { Notice, Picker, Row } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useGuardrails } from "../../models/sandbox/guardrails/useGuardrails";
import { FOLLOW, postureWord, type RuleChoice, ruleChoices, ruleWord, USE_CASE_ICONS, useCaseNote, useCaseTitle } from "../../models/sandbox/guardrails/guardrailWords";

const { useCase, title, note } = defineProps<{
    useCase: GuardrailUseCase;
    /** Its name in place of the use case's own, where the group it stands in already says that. */
    title?: string;
    /** Said under the title in place of the use case's own note, where the page it stands on changes what is worth saying. */
    note?: string;
}>();

const t = useT();
const guardrails = useGuardrails();
const { document, canSet, saving, refusal } = guardrails;

const name = computed(() => title ?? useCaseTitle(useCase));
const posture = computed(() => (document.value === undefined ? undefined : postureWord(document.value.posture)));
const postureRule = computed(() => guardrails.postureRule(useCase));
// The owner's answer for the whole use case, when there is one.
const own = computed(() => document.value?.useCases[useCase]);
const choice = computed<RuleChoice | undefined>(() => (document.value === undefined ? undefined : (own.value ?? FOLLOW)));

const options = computed(() =>
    posture.value === undefined || postureRule.value === undefined
        ? []
        : ruleChoices(guardrailRulesOf(useCase), {
              rule: postureRule.value,
              from: posture.value,
              hint: t(`sandbox.guardrails.followPostureHint`, { posture: posture.value }),
          }),
);
const chosenLabel = computed(() => options.value.find((option) => option.value === choice.value)?.label);

const pick = (next: RuleChoice | undefined): void => {
    if (next !== undefined && next !== choice.value) {
        void guardrails.write({ kind: `useCase`, useCase, rule: next === FOLLOW ? undefined : next });
    }
};
</script>

<template>
    <Row v-if="guardrails.knows(useCase)" :icon="USE_CASE_ICONS[useCase]" :title="name" :data-guardrail="useCase">
        <!-- In full, not clipped to a line: what each answer does here is the reason to read the row. -->
        <template #description>{{ note ?? useCaseNote(useCase) }}</template>
        <template #control>
            <Picker
                v-if="canSet"
                :model-value="choice"
                :options="options"
                :disabled="document === undefined || saving"
                class="w-52 justify-between text-xs"
                :aria-label="name"
                :header="name"
                @update:model-value="pick"
            />
            <span v-else-if="chosenLabel !== undefined" class="text-xs text-muted">{{ chosenLabel }}</span>
        </template>
        <template v-if="own !== undefined || refusal !== undefined || $slots[`below`]" #below>
            <div class="flex flex-col gap-2">
                <p v-if="own !== undefined && posture !== undefined && postureRule !== undefined" class="text-2xs text-muted">
                    {{ t(`sandbox.guardrails.setOwn`, { posture, rule: ruleWord(postureRule) }) }}
                </p>
                <slot name="below" />
                <Notice v-if="refusal !== undefined" :of="refusal" />
            </div>
        </template>
    </Row>
</template>
