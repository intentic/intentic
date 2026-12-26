<script setup lang="ts">
import { returned, type WhenAway } from "@intentic/sandbox-contract/schemas/when-away";
import { Button, Notice, Row, RowGroup, RowNote, ToggleSwitch } from "@intentic/ui";
import { formatClock } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { useWhenAway } from "../../../../models/sandbox/guardrails/awayQuestions";
import { SANDBOX_SETTINGS_KEY, useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import AwayMinutes from "../../../../parts/sandbox/AwayMinutes.vue";
import HintLanes from "../../../../components/hint/HintLanes.vue";

// WHEN THE OWNER IS AWAY (settings `whenAway`, contract schemas/when-away.ts): one switch, and how long nobody has to have
// been at the editor. Until 2026-12-22 this was a night with hours on the sandbox's clock, which the wait beside it had
// made say nothing of its own. What a question gets then is the guardrails' answer (`agents.nightQuestions`), said here and
// changed there. "I'm leaving", pressed on the Agents board, holds whatever the switch says, so it is a row of its own.

const t = useT();

const sandbox = inject(SANDBOX_SETTINGS_KEY, useSandboxSettings, true);
const { patch, refusal } = sandbox;
const { away, questions } = useWhenAway(sandbox);

// The fields travel as one object, so every change writes the whole of it back.
const change = (fields: Partial<WhenAway>): void => {
    if (away.value !== undefined) {
        patch({ whenAway: { ...away.value, ...fields } });
    }
};
const stay = (): void => {
    if (away.value !== undefined) {
        patch({ whenAway: returned(away.value) });
    }
};

// What a question gets then, in the guardrails' own words, and drawn on the row's name.
const answer = computed(() => {
    const question = { icon: `question-circle`, text: t(`sandbox.agentWhenAway.hint.question`) } as const;
    return questions.value === `defer`
        ? {
              label: t(`sandbox.agentWhenAway.defer`),
              title: t(`sandbox.agentWhenAway.hint.deferTitle`),
              steps: [
                  question,
                  { icon: `play`, text: t(`sandbox.agentWhenAway.hint.rest`) },
                  { icon: `user`, text: t(`sandbox.agentWhenAway.hint.asks`) },
              ] as const,
          }
        : {
              label: t(`sandbox.agentWhenAway.decide`),
              title: t(`sandbox.agentWhenAway.hint.decideTitle`),
              steps: [
                  question,
                  { icon: `check`, text: t(`sandbox.agentWhenAway.hint.picks`) },
                  { icon: `list-check`, text: t(`sandbox.agentWhenAway.hint.lists`) },
              ] as const,
          };
});
</script>

<template>
    <RowGroup v-if="away !== undefined" data-setting="agent-when-away" :label="t(`sandbox.agentWhenAway.group`)">
        <Row icon="moon" :title="t(`sandbox.agentWhenAway.carryOn`)">
            <template #control>
                <span class="flex items-center gap-3">
                    <AwayMinutes v-if="away.carryOn" :minutes="away.afterMinutes" @change="(afterMinutes: number) => change({ afterMinutes })" />
                    <ToggleSwitch
                        :model-value="away.carryOn"
                        :aria-label="t(`sandbox.agentWhenAway.carryOn`)"
                        @update:model-value="(carryOn: boolean) => change({ carryOn })"
                    />
                </span>
            </template>
        </Row>
        <Row
            v-if="away.leftAt !== undefined"
            data-away-left
            icon="moon-fill"
            :title="t(`sandbox.agentWhenAway.left`)"
            :description="t(`sandbox.agentWhenAway.leftNote`, { since: formatClock(away.leftAt) })"
        >
            <template #control>
                <Button size="small" tier="boring" @click="stay">{{ t(`sandbox.agentWhenAway.stay`) }}</Button>
            </template>
        </Row>
        <template v-if="away.carryOn || away.leftAt !== undefined">
            <Row icon="comments" :title="t(`sandbox.agentWhenAway.questions`)" data-away-questions>
                <template #hint><HintLanes :title="answer.title" :lanes="[{ steps: answer.steps }]" /></template>
                <template #control>
                    <span class="text-xs text-muted">{{ answer.label }}</span>
                    <Button :as="RouterLink" :to="here(page.sandboxSettings(`guardrails`))" size="small" tier="quiet">
                        {{ t(`sandbox.agentProceed.changeInGuardrails`) }}
                    </Button>
                </template>
            </Row>
            <!-- Its own line, never the tail of a description a narrow pane cuts off: what someone gone must be able to trust. -->
            <RowNote>{{ t(`sandbox.agentWhenAway.stillAsks`) }}</RowNote>
        </template>
        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
    </RowGroup>
</template>
