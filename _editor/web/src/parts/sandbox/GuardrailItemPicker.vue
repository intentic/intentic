<!-- One item's answer under a guardrail use case (one secret, one computer, one service), where that item is shown. Its
     first choice follows the use case, worded as what that gives now and what it follows ("Allow · all secrets"), so the
     closed picker always says what happens and why; the rest are the answers the use case takes. A pick saves on its own,
     straight to the guardrails document; only the owner or Full access may make one, and anybody else reads the answer. -->
<script setup lang="ts">
import { guardrailItemKey, type GuardrailRule, guardrailRulesOf, type GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import { Notice, Picker } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { FOLLOW, itemRuleHint, type RuleChoice, ruleChoices } from "../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../models/sandbox/guardrails/useGuardrails";

const {
    useCase,
    item,
    from,
    label,
    rules,
    variant = `input`,
} = defineProps<{
    useCase: GuardrailUseCase;
    item: string;
    /** What following means here, in the reader's words: "all secrets", "all computers". */
    from: string;
    /** Names the picker for a screen reader and heads its panel. */
    label: string;
    /** The answers offered, when fewer than the use case takes. */
    rules?: readonly GuardrailRule[];
    variant?: `input` | `ghost`;
}>();

const t = useT();
const guardrails = useGuardrails();
const { document, canSet, saving, refusal } = guardrails;

const followed = computed(() => guardrails.follows(useCase, item));
const own = computed(() => document.value?.items[guardrailItemKey(useCase, item)]);
const choice = computed<RuleChoice | undefined>(() => (document.value === undefined ? undefined : (own.value ?? FOLLOW)));
const options = computed(() =>
    followed.value === undefined
        ? []
        : ruleChoices(
              rules ?? guardrailRulesOf(useCase, item),
              { rule: followed.value, from, hint: t(`sandbox.guardrails.followItemHint`, { from }) },
              (rule) => itemRuleHint(useCase, rule),
          ),
);
const chosenLabel = computed(() => options.value.find((option) => option.value === choice.value)?.label);

const pick = (next: RuleChoice | undefined): void => {
    if (next !== undefined && next !== choice.value) {
        void guardrails.write({ kind: `item`, useCase, item, rule: next === FOLLOW ? undefined : next });
    }
};
</script>

<template>
    <span v-if="guardrails.served.value" class="flex min-w-0 flex-col items-start gap-1">
        <Picker
            v-if="canSet"
            :model-value="choice"
            :options="options"
            :variant="variant"
            :disabled="document === undefined || saving"
            :class="variant === `ghost` ? `text-sm` : `w-52 justify-between text-xs`"
            :aria-label="label"
            :header="label"
            @update:model-value="pick"
        />
        <span v-else-if="chosenLabel !== undefined" :class="variant === `ghost` ? `py-1 text-sm text-content` : `text-xs text-muted`">{{ chosenLabel }}</span>
        <Notice v-if="refusal !== undefined" :of="refusal" />
    </span>
</template>
