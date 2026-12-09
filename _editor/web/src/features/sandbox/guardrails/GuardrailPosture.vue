<!-- The one switch over every guardrail: Comfort, where nothing waits for a person, or Secure, where every use case below
     asks. Two rows, each with what it means in one sentence, drawn by the kit's ChoiceRows as the sandbox's mode choice
     is (parts/sandbox/ModeChoice.vue). Under it, how many use cases answer otherwise than the posture, which is what
     makes the switch a promise or not, and, while any answer is Queue, where a queued step waits (a need, in its chat
     and on its agent's card). Only the owner or Full access flips it; anybody else reads which it is. -->
<script setup lang="ts">
import type { GuardrailPosture } from "@intentic/sandbox-contract/schemas/guardrails";
import { ChoiceRows, Notice, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useId } from "vue";
import { differingCount, postureWord } from "../../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";

const t = useT();
const guardrails = useGuardrails();
const { view, document, canSet, saving, refusal, served } = guardrails;

const POSTURES = [`comfort`, `secure`] as const satisfies readonly GuardrailPosture[];
const posture = computed(() => document.value?.posture);
const labelId = useId();

const choose = (next: GuardrailPosture | undefined): void => {
    if (next !== undefined && canSet.value && !saving.value && next !== posture.value) {
        void guardrails.write({ kind: `posture`, posture: next });
    }
};

const options = computed(() => POSTURES.map((value) => ({ value, title: postureWord(value), note: t(`sandbox.guardrails.posture.${value}.note`) })));

const differing = computed(() => (view.value === undefined ? undefined : differingCount(view.value)));
const differingLine = computed(() => {
    if (differing.value === undefined || posture.value === undefined) {
        return undefined;
    }
    const name = postureWord(posture.value);
    return differing.value === 0
        ? t(`sandbox.guardrails.posture.allFollow`, { posture: name })
        : t(`sandbox.guardrails.posture.differ`, { count: differing.value, total: view.value?.effective.length ?? 0, posture: name });
});
// Said only while some answer is Queue: with none, the line would answer a question nobody has.
const queues = computed(() => view.value?.effective.some((entry) => entry.rule === `queue`) === true);
</script>

<template>
    <RowGroup data-setting="guardrails-posture" :label="t(`sandbox.guardrails.posture.group`)">
        <RowNote v-if="!served" variant="block">{{ t(`sandbox.guardrails.posture.older`) }}</RowNote>
        <template v-else>
            <RowNote variant="block">
                <span :id="labelId" class="sr-only">{{ t(`sandbox.guardrails.posture.group`) }}</span>
                <ChoiceRows
                    :model-value="posture"
                    :options="options"
                    :labelled-by="labelId"
                    :disabled="!canSet || posture === undefined"
                    @update:model-value="choose"
                />
            </RowNote>
            <RowNote v-if="view?.unreadable === true" variant="block">
                <Notice tone="warning">{{ t(`sandbox.guardrails.posture.unreadable`) }}</Notice>
            </RowNote>
            <RowNote v-if="differingLine !== undefined" variant="block" data-guardrails-differ>
                <span class="text-xs text-muted">{{ differingLine }}</span>
            </RowNote>
            <RowNote v-if="queues" variant="block" data-guardrails-queued>
                <p class="text-xs leading-snug text-muted">{{ t(`sandbox.guardrails.posture.queued`) }}</p>
            </RowNote>
            <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
        </template>
    </RowGroup>
</template>
