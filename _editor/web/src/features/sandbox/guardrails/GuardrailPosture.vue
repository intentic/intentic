<!-- The one choice over every guardrail: Comfort, where work continues and only a few risky steps queue, or Secure, where
     every use case below asks. Drawn as every setting on this page and its neighbours is (the Privacy shield's mode is the
     model): a group over one row, its glyph, its name, the picked posture's line as its description, and the choice as
     the row's control. A press saves and visibly changes two things: the line under the name, and every "· Comfort"
     answer below that follows it. Under the line, only while some use case is set apart, how many are, which is what makes
     the posture a promise or not. Only the owner or Full access flips it; anybody else reads which it is.
     Rejected twice (2026-12-14/15): ChoiceRows tiles on the card with two notes in bands of their own under them, then
     the same tiles bare under a heading with the notes loose below; neither looked like any other block here. -->
<script setup lang="ts">
import type { GuardrailPosture } from "@intentic/sandbox-contract/schemas/guardrails";
import { Notice, Row, RowGroup, RowNote, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { differingCount, postureWord } from "../../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";

const t = useT();
const guardrails = useGuardrails();
const { view, document, canSet, saving, refusal, served } = guardrails;

const POSTURES = [`comfort`, `secure`] as const satisfies readonly GuardrailPosture[];
const posture = computed(() => document.value?.posture);
const options = computed(() => POSTURES.map((value) => ({ value, label: postureWord(value) })));

const choose = (next: GuardrailPosture): void => {
    if (canSet.value && !saving.value && next !== posture.value) {
        void guardrails.write({ kind: `posture`, posture: next });
    }
};

const differing = computed(() => (view.value === undefined ? 0 : differingCount(view.value)));
</script>

<template>
    <RowGroup data-setting="guardrails-posture" :label="t(`sandbox.guardrails.posture.group`)">
        <RowNote v-if="!served" icon="exclamation-triangle" tone="warning">{{ t(`sandbox.guardrails.posture.older`) }}</RowNote>
        <template v-else>
            <Row icon="pause" :title="t(`sandbox.guardrails.posture.title`)" data-guardrails-posture>
                <template v-if="posture !== undefined" #description>{{ t(`sandbox.guardrails.posture.${posture}.note`) }}</template>
                <template #control>
                    <SegmentedControl
                        v-if="canSet && posture !== undefined"
                        :model-value="posture"
                        :options="options"
                        :aria-label="t(`sandbox.guardrails.posture.title`)"
                        @update:model-value="choose"
                    />
                    <span v-else-if="posture !== undefined" class="text-xs text-muted">{{ postureWord(posture) }}</span>
                </template>
                <template v-if="(differing > 0 && posture !== undefined) || refusal !== undefined" #below>
                    <div class="flex flex-col gap-2">
                        <p v-if="differing > 0 && posture !== undefined" class="text-2xs text-muted" data-guardrails-differ>
                            {{ t(`sandbox.guardrails.posture.differ`, { count: differing, total: view?.effective.length ?? 0, posture: postureWord(posture) }) }}
                        </p>
                        <Notice v-if="refusal !== undefined" :of="refusal" />
                    </div>
                </template>
            </Row>
            <RowNote v-if="view?.unreadable === true" icon="exclamation-triangle" tone="warning">{{ t(`sandbox.guardrails.posture.unreadable`) }}</RowNote>
        </template>
    </RowGroup>
</template>
