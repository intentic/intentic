<!-- The most one conversation may spend from the wallet in a UTC day, asked or not, under the wallet's own daily cap
     (2026-12-21). Beside the cap for payments made unasked and read and written the same way, as one amount in dollars
     that saves when the box is left; left empty, a conversation has no ceiling of its own. A daemon older than the
     route draws nothing here. -->
<script setup lang="ts">
import { GuardrailUsdSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { Notice, Row, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";

const t = useT();
const guardrails = useGuardrails();
const { document, canSet, saving, refusal, conversationCapServed } = guardrails;

const stored = computed(() => document.value?.paymentConversationCapUsd);
const typed = ref(``);
watch(stored, (cap) => (typed.value = cap ?? ``), { immediate: true });
const invalid = ref(false);
// The model keeps one refusal for every guardrail write: this row says it only for a write it made.
const wrote = ref(false);

const commit = (): void => {
    const amount = typed.value.trim().replace(/^\$/, ``);
    invalid.value = amount !== `` && !GuardrailUsdSchema.safeParse(amount).success;
    const next = amount === `` ? undefined : amount;
    if (!invalid.value && next !== stored.value) {
        wrote.value = true;
        void guardrails.write({ kind: `conversationCap`, paymentConversationCapUsd: next });
    }
};
</script>

<template>
    <Row
        v-if="conversationCapServed"
        icon="comments"
        :title="t(`sandbox.guardrails.conversationCap.title`)"
        :description="t(`sandbox.guardrails.conversationCap.note`)"
        data-guardrails-conversation-cap
    >
        <template #control>
            <label v-if="canSet" class="flex items-center gap-1 text-xs text-muted">
                <span aria-hidden="true">$</span>
                <input
                    v-model="typed"
                    inputmode="decimal"
                    :placeholder="t(`sandbox.guardrails.conversationCap.none`)"
                    :disabled="document === undefined || saving"
                    :aria-label="t(`sandbox.guardrails.conversationCap.title`)"
                    :class="ui.input({ size: `sm` }, 'w-24 text-right')"
                    @change="commit"
                    @keydown.enter.prevent="commit"
                />
            </label>
            <span v-else class="text-xs text-muted">{{ stored === undefined ? t(`sandbox.guardrails.conversationCap.none`) : `$${stored}` }}</span>
        </template>
        <template v-if="invalid || (wrote && refusal !== undefined)" #below>
            <p v-if="invalid" class="text-2xs text-warning">{{ t(`sandbox.guardrails.cap.invalid`) }}</p>
            <Notice v-if="wrote && refusal !== undefined" :of="refusal" />
        </template>
    </Row>
</template>
