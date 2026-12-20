<script setup lang="ts">
import {
    NIGHT_AWAY_MINUTES,
    nightByHandUntil,
    type NightHours,
    NightHoursSchema,
    type NightQuestions,
    nightLength,
} from "@intentic/sandbox-contract/schemas/night-hours";
import { asZone, localZone, UTC, zoneLabel } from "@intentic/sandbox-contract/time";
import { Button, Notice, Row, RowGroup, RowNote, SegmentedControl } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { formatClock } from "@intentic/ui/format";
import ToggleSwitch from "primevue/toggleswitch";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { useNightQuestions } from "../../../../models/sandbox/guardrails/nightQuestions";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import NightRange from "../../../../parts/sandbox/NightRange.vue";
import { useT } from "@intentic/ui/i18n";

// THE OWNER'S NIGHT (settings `nightHours`, contract schemas/night-hours.ts). On from 23:00 to 07:00 until the owner moves
// or switches it off: while it lasts and nobody is at the editor, an agent's own question no longer parks its turn until
// morning; so does half an hour with nobody at the editor, at any hour, which only the switch's own line says. The rows are
// read from settings, and only once they are read: a page still loading says nothing about the switch, since the file
// may hold either answer. The hours are read
// on the sandbox's clock, the Clock row beside this group, which is named here only when it is not the reader's own.
// What a question gets is one answer with two values, the chosen one's consequence said under it rather than hidden in
// a tooltip, since it is the part a reader has to believe before switching this on.
// WHO ANSWERS IT (2026-12-19): the guardrails, as every other "does an agent stop for you" answer is (use case
// `agents.nightQuestions`: Comfort goes with the agent's pick, Secure saves it for morning). This row says what is in
// force and links there. The value this file kept (`nightHours.questions`) still holds a question for morning where it
// says so (contract night-hours.ts `nightQuestionsBy`); the Guardrails page lists it as an exception to remove. A sandbox
// older than that use case still reads the value here, so it keeps its own choice.

const t = useT();

const { settings, patch, refusal } = useSandboxSettings();

const night = computed((): NightHours => settings.value?.nightHours ?? { ...NightHoursSchema.parse({}), daily: false });
// The four fields travel as one object, so every row writes the whole of it back.
const patchNight = (change: Partial<NightHours>): void => patch({ nightHours: { ...night.value, ...change } });

const zone = computed(() => asZone(settings.value?.timezone) ?? UTC);

// A night begun by hand (the Agents board's moon), in force whatever the switch says: said here as its own row, so the
// switch above never reads as the whole story while one is running. Its times are instants, so on the reader's clock.
const now = useNow(() => night.value.asleepSince !== undefined, 60_000);
const byHandUntil = computed(() => nightByHandUntil(night.value, zone.value, now.value));
const byHandLine = computed(() =>
    night.value.asleepSince === undefined ? `` : t(`sandbox.agentNightHours.byHandNote`, { since: formatClock(night.value.asleepSince) }),
);
const endByHand = (): void => {
    const { asleepSince: _ended, ...rest } = night.value;
    patch({ nightHours: rest });
};

// How long the night is, and on whose clock where that is not the reader's: "8 h a night, on Europe/Warsaw time".
const lengthLine = computed(() => {
    const minutes = nightLength(night.value);
    if (minutes === 0) {
        return t(`sandbox.agentNightHours.empty`);
    }
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    const length =
        rest === 0 ? t(`sandbox.agentNightHours.hoursOnly`, { hours }) : t(`sandbox.agentNightHours.hoursMinutes`, { hours, minutes: rest });
    const named = zoneLabel(zone.value, localZone());
    return named === undefined ? t(`sandbox.agentNightHours.length`, { length }) : t(`sandbox.agentNightHours.lengthOn`, { length, zone: named });
});

const QUESTION_OPTIONS = computed(() => [
    { label: t(`sandbox.agentNightHours.decide`), value: `decide` },
    { label: t(`sandbox.agentNightHours.defer`), value: `defer` },
]);
const { guarded, answer } = useNightQuestions(() => night.value.questions);
const questions = computed<NightQuestions>({
    get: () => answer.value ?? night.value.questions,
    set: (value) => patchNight({ questions: value }),
});
// What the chosen answer does, under the choice; what night hours never answer is the group's own note below it.
const questionsNote = computed(() =>
    questions.value === `decide` ? t(`sandbox.agentNightHours.decideBrief`) : t(`sandbox.agentNightHours.deferBrief`),
);
const questionsWord = computed(() => (questions.value === `decide` ? t(`sandbox.agentNightHours.decide`) : t(`sandbox.agentNightHours.defer`)));
</script>

<template>
    <RowGroup data-setting="agent-night-hours" :label="t(`sandbox.agentNightHours.group`)">
        <Row icon="moon" :title="t(`sandbox.agentNightHours.keep`)" :description="t(`sandbox.agentNightHours.keepNote`, { minutes: NIGHT_AWAY_MINUTES })">
            <template #control>
                <ToggleSwitch :model-value="night.daily" :disabled="settings === undefined" @update:model-value="(daily: boolean) => patchNight({ daily })" />
            </template>
        </Row>
        <Row
            v-if="byHandUntil !== undefined"
            data-night-by-hand
            icon="moon-fill"
            :title="t(`sandbox.agentNightHours.byHand`, { time: formatClock(byHandUntil) })"
            :description="byHandLine"
        >
            <template #control>
                <Button size="small" tier="boring" @click="endByHand">{{ t(`sandbox.agentNightHours.endByHand`) }}</Button>
            </template>
        </Row>
        <template v-if="night.daily">
            <Row icon="clock" :title="t(`sandbox.agentNightHours.hours`)" :description="lengthLine">
                <template #control>
                    <NightRange :hours="night" :disabled="settings === undefined" @change="patchNight" />
                </template>
            </Row>
            <Row
                v-if="guarded"
                data-night-questions="guardrails"
                icon="comments"
                :title="t(`sandbox.agentNightHours.questions`)"
                :description="t(`sandbox.agentNightHours.fromGuardrails`, { answer: questionsWord, brief: questionsNote })"
            >
                <template #control>
                    <Button :as="RouterLink" :to="here(page.sandboxSettings(`guardrails`))" size="small" tier="quiet">
                        {{ t(`sandbox.agentProceed.changeInGuardrails`) }}
                    </Button>
                </template>
            </Row>
            <Row v-else icon="comments" :title="t(`sandbox.agentNightHours.questions`)" :description="questionsNote">
                <template #control>
                    <SegmentedControl
                        v-model="questions"
                        :options="QUESTION_OPTIONS"
                        size="xs"
                        :wrap="true"
                        :class="{ 'pointer-events-none opacity-60': settings === undefined }"
                    />
                </template>
            </Row>
            <!-- Its own line, never the tail of a description a narrow pane cuts off: what a sleeper must be able to trust. -->
            <RowNote>{{ t(`sandbox.agentNightHours.questionsNote`) }}</RowNote>
        </template>
        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
    </RowGroup>
</template>
