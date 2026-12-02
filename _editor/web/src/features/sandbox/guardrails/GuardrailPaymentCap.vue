<!-- The largest payment that goes through unasked while payments are allowed; one above it is queued for the owner. Beside
     the payments row, as one amount in dollars that saves when the box is left. It replaced each wallet's own
     "auto-approve under" amount on 2026-12-02. -->
<script setup lang="ts">
import { GuardrailUsdSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { Notice, Row, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";

const t = useT();
const guardrails = useGuardrails();
const { document, canSet, saving, refusal } = guardrails;

const stored = computed(() => document.value?.paymentCapUsd);
const typed = ref(``);
watch(stored, (cap) => (typed.value = cap ?? ``), { immediate: true });
const invalid = ref(false);

// Only while payments are allowed does the cap decide anything; otherwise each one queues or asks whatever it costs.
const deciding = computed(() => guardrails.decide(`payments`)?.rule === `allow`);

const commit = (): void => {
    const amount = typed.value.trim().replace(/^\$/, ``);
    invalid.value = !GuardrailUsdSchema.safeParse(amount).success;
    if (!invalid.value && amount !== stored.value) {
        void guardrails.write({ kind: `cap`, paymentCapUsd: amount });
    }
};
</script>

<template>
    <Row
        icon="usage"
        :title="t(`sandbox.guardrails.cap.title`)"
        :description="deciding ? t(`sandbox.guardrails.cap.note`) : t(`sandbox.guardrails.cap.notDeciding`)"
        data-guardrails-cap
    >
        <template #control>
            <label v-if="canSet" class="flex items-center gap-1 text-xs text-muted">
                <span aria-hidden="true">$</span>
                <input
                    v-model="typed"
                    inputmode="decimal"
                    :disabled="document === undefined || saving"
                    :aria-label="t(`sandbox.guardrails.cap.title`)"
                    :class="ui.input({ size: `sm` }, 'w-24 text-right')"
                    @change="commit"
                    @keydown.enter.prevent="commit"
                />
            </label>
            <span v-else-if="stored !== undefined" class="text-xs text-muted">${{ stored }}</span>
        </template>
        <template v-if="invalid || refusal !== undefined" #below>
            <p v-if="invalid" class="text-2xs text-warning">{{ t(`sandbox.guardrails.cap.invalid`) }}</p>
            <Notice v-if="refusal !== undefined" :of="refusal" />
        </template>
    </Row>
</template>
